import areaData from '../../data/area-codes.json' with { type: 'json' };
import { nanpAreaCode } from '../phone.ts';
import type { HoursCheck } from '../receipt.ts';
import { FREQUENCY_CAPS, RULES_VERSION, fmtWindow, localMoment, stateForNumber, windowVerdict } from './rules.ts';

const AREA: Record<string, string[]> = (areaData as { area_codes: Record<string, string[]> }).area_codes;

export function zonesForNumber(e164: string): string[] | null {
  const ac = nanpAreaCode(e164);
  if (!ac) return null;
  return AREA[ac] ?? null;
}

const REASON: Record<string, string> = {
  too_early: 'before the allowed start time',
  too_late: 'after the allowed end time',
  sunday: 'on a day with no sales calls allowed',
  holiday: 'on a legal holiday with no sales calls allowed',
};

/**
 * Calling hours and frequency (rules.ts): the federal 8 AM–9 PM window, or the stricter state rule (Sunday and
 * holiday bans included), in every time zone of the area code; plus the state's same-day call cap.
 * `priorCalls24h` = calls by this client to this number in the 24 hours before this call.
 */
export function checkHours(toE164: string, startedAtIso: string, opts: { priorCalls24h?: number } = {}): HoursCheck {
  const zones = zonesForNumber(toE164);
  if (!zones || zones.length === 0) {
    return { result: 'missing', basis: 'area_code', note: 'Not a US/Canada number with a known area code.' };
  }
  const state = stateForNumber(toE164);
  const when = new Date(startedAtIso);
  const moments = zones.map((tz) => ({ tz, m: localMoment(when, tz) }));
  const verdicts = moments.map(({ tz, m }) => ({ tz, m, v: windowVerdict(state, m) }));
  const bad = verdicts.find((x) => !x.v.allowed);
  const rule = verdicts[0]!.v;

  const cap = state ? FREQUENCY_CAPS[state] : undefined;
  const prior = opts.priorCalls24h ?? 0;
  const frequency = cap ? { calls_24h: prior + 1, max: cap.max, cite: cap.cite } : null;
  const overCap = !!cap && prior + 1 > cap.max;

  const window = fmtWindow(rule.window);
  let note: string;
  const capText = overCap ? `Call ${prior + 1} to this number in 24 hours; ${state} allows ${cap!.max} sales calls on the same subject.` : '';
  const bothCites = bad && overCap && bad.v.cite !== cap!.cite ? `${bad.v.cite}; ${cap!.cite}` : null;
  if (bad) note = `Called ${REASON[bad.v.reason]}${bad.v.window ? ` (${fmtWindow(bad.v.window)})` : ''} in ${state ?? 'the area code\u2019s region'}.${overCap ? ` ${capText}` : ''} Rule: ${bothCites ?? bad.v.cite}.`;
  else if (overCap) note = `${capText} Rule: ${cap!.cite}.`;
  else note = `Within ${window}${state ? ` (${state} rule: ${rule.cite})` : ` (${rule.cite})`}.`;

  return {
    result: bad || overCap ? 'fail' : 'pass',
    basis: 'area_code',
    state,
    local_times: moments.map(({ tz, m }) => ({ time_zone: tz, local_time: m.label })),
    allowed_window: window,
    reason: bad ? (bad.v.reason as HoursCheck['reason']) : overCap ? 'too_many_calls' : 'ok',
    rule: bothCites ?? (bad ? bad.v.cite : overCap ? cap!.cite : rule.cite),
    frequency,
    rules_version: RULES_VERSION,
    note,
  };
}
