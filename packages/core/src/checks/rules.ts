/**
 * US calling rules the checks encode (research/notes/Call check rules and winning demo/us_call_rules.md, Dec 2026).
 * Each rule carries its citation so a receipt can say which rule it applied. Where sources disagree we use the
 * stricter value. The state is taken from the area code (libphonenumber geocoding); people keep numbers when they
 * move, so the receipt says "based on the area code".
 * RULES_VERSION changes whenever a parameter changes; it is sealed into every receipt.
 */
import stateData from '../../data/area-states.json' with { type: 'json' };
import { nanpAreaCode } from '../phone.ts';

export const RULES_VERSION = '2026-12-25';

const AREA_STATE: Record<string, string> = (stateData as { states: Record<string, string> }).states;

export function stateForNumber(e164: string): string | null {
  const ac = nanpAreaCode(e164);
  return ac ? (AREA_STATE[ac] ?? null) : null;
}

/** [open, close) in minutes after local midnight; null = no calls that day. */
type Window = [number, number] | null;
interface StateHours {
  weekday: Window;
  saturday: Window;
  sunday: Window;
  holidaysBanned: boolean;
  cite: string;
  from?: string; // ISO date the rule takes effect
}

const h = (a: number, b: number): Window => [a * 60, b * 60];
export const FEDERAL: StateHours = { weekday: h(8, 21), saturday: h(8, 21), sunday: h(8, 21), holidaysBanned: false, cite: '47 CFR 64.1200(c)(1)' };

/** States stricter than the federal 8 AM–9 PM window. */
export const STATE_HOURS: Record<string, StateHours> = {
  AL: { weekday: h(8, 20), saturday: h(8, 20), sunday: null, holidaysBanned: true, cite: 'Ala. Admin. Code r. 770-X-5-.17' },
  CT: { weekday: h(9, 20), saturday: h(9, 20), sunday: h(9, 20), holidaysBanned: false, cite: 'Conn. Gen. Stat. 42-288a' },
  FL: { weekday: h(8, 20), saturday: h(8, 20), sunday: h(8, 20), holidaysBanned: false, cite: 'Fla. Stat. 501.616(6)' },
  KY: { weekday: h(10, 21), saturday: h(10, 21), sunday: h(10, 21), holidaysBanned: false, cite: 'KRS 367.46955' },
  LA: { weekday: h(8, 20), saturday: h(8, 20), sunday: null, holidaysBanned: true, cite: 'LPSC General Order R-35852' },
  MD: { weekday: h(8, 20), saturday: h(8, 20), sunday: h(8, 20), holidaysBanned: false, cite: 'Md. Com. Law 14-4502' },
  MA: { weekday: h(8, 20), saturday: h(8, 20), sunday: h(8, 20), holidaysBanned: false, cite: 'M.G.L. c.159C §3' },
  MI: { weekday: h(9, 21), saturday: h(9, 21), sunday: h(9, 21), holidaysBanned: false, cite: 'MCL 750.540e' },
  MN: { weekday: h(9, 21), saturday: h(9, 21), sunday: h(9, 21), holidaysBanned: false, cite: 'Minn. Stat. 325E.30' },
  MS: { weekday: h(8, 20), saturday: h(8, 20), sunday: null, holidaysBanned: false, cite: 'Miss. Code 77-3-723' },
  NV: { weekday: h(9, 20), saturday: h(9, 20), sunday: h(9, 20), holidaysBanned: false, cite: 'NRS 598.0918' },
  NM: { weekday: h(9, 21), saturday: h(9, 21), sunday: h(9, 21), holidaysBanned: false, cite: 'NMSA 57-12-22' },
  OK: { weekday: h(8, 20), saturday: h(8, 20), sunday: h(8, 20), holidaysBanned: false, cite: '15 O.S. 775C.4' },
  OR: { weekday: h(8, 20), saturday: h(8, 20), sunday: h(8, 20), holidaysBanned: false, cite: 'ORS 646.563' },
  PA: { weekday: h(9, 19), saturday: h(9, 19), sunday: null, holidaysBanned: true, cite: 'Pa. Act 47 of 2026 §5(a)', from: '2026-10-18' },
  RI: { weekday: h(9, 18), saturday: h(10, 17), sunday: null, holidaysBanned: true, cite: 'R.I. Gen. Laws 5-61-3.6' },
  SD: { weekday: h(9, 21), saturday: h(9, 21), sunday: null, holidaysBanned: false, cite: 'SDCL 37-30A-3' },
  TX: { weekday: h(9, 21), saturday: h(9, 21), sunday: h(12, 21), holidaysBanned: false, cite: 'Tex. Bus. & Com. Code 301.051' },
  UT: { weekday: h(8, 21), saturday: h(8, 21), sunday: null, holidaysBanned: true, cite: 'Utah Code 13-25a-103' },
  WA: { weekday: h(8, 20), saturday: h(8, 20), sunday: h(8, 20), holidaysBanned: false, cite: 'RCW 80.36.390' },
  WY: { weekday: h(8, 20), saturday: h(8, 20), sunday: h(8, 20), holidaysBanned: false, cite: 'W.S. 40-12-302' },
};

/** Same-person, same-subject sales-call caps per rolling 24 hours. */
export const FREQUENCY_CAPS: Record<string, { max: number; cite: string }> = {
  FL: { max: 3, cite: 'Fla. Stat. 501.616(6)' },
  OK: { max: 3, cite: '15 O.S. 775C.4' },
  MD: { max: 3, cite: 'Md. Com. Law 14-4502' },
};

/** States where everyone on the call must agree to recording (either party's state counts). */
export const ALL_PARTY_RECORDING = new Set(['CA', 'CT', 'DE', 'FL', 'IL', 'MD', 'MA', 'MI', 'MT', 'NV', 'NH', 'PA', 'WA']);

/** Federal legal holidays of a year (actual and observed dates), as YYYY-MM-DD. States without their own list use these. */
export function federalHolidays(year: number): Set<string> {
  const iso = (m: number, d: number) => `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const nth = (m: number, weekday: number, n: number) => {
    const first = new Date(Date.UTC(year, m - 1, 1)).getUTCDay();
    return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
  };
  const last = (m: number, weekday: number) => {
    const days = new Date(Date.UTC(year, m, 0)).getUTCDate();
    const lastDow = new Date(Date.UTC(year, m - 1, days)).getUTCDay();
    return days - ((lastDow - weekday + 7) % 7);
  };
  const out = new Set<string>();
  const fixed = (m: number, d: number) => {
    out.add(iso(m, d));
    const dow = new Date(Date.UTC(year, m - 1, d)).getUTCDay();
    if (dow === 6) out.add(new Date(Date.UTC(year, m - 1, d - 1)).toISOString().slice(0, 10)); // observed Friday
    if (dow === 0) out.add(new Date(Date.UTC(year, m - 1, d + 1)).toISOString().slice(0, 10)); // observed Monday
  };
  fixed(1, 1); fixed(6, 19); fixed(7, 4); fixed(11, 11); fixed(12, 25);
  out.add(iso(1, nth(1, 1, 3))); // MLK Day
  out.add(iso(2, nth(2, 1, 3))); // Presidents Day
  out.add(iso(5, last(5, 1))); // Memorial Day
  out.add(iso(9, nth(9, 1, 1))); // Labor Day
  out.add(iso(10, nth(10, 1, 2))); // Columbus Day
  out.add(iso(11, nth(11, 4, 4))); // Thanksgiving
  return out;
}

export interface LocalMoment {
  date: string; // YYYY-MM-DD local
  minutes: number;
  dow: number; // 0 = Sunday
  label: string; // HH:MM
}

export function localMoment(when: Date, timeZone: string): LocalMoment {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' })
      .formatToParts(when)
      .map((p) => [p.type, p.value]),
  );
  const hh = Number(parts.hour);
  const mm = Number(parts.minute);
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday!);
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: hh * 60 + mm, dow, label: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}` };
}

/** The rule that applies in a state on a local date (state rule if in force, else federal). */
export function rulesFor(state: string | null, localDate: string): StateHours & { state: string | null } {
  const s = state ? STATE_HOURS[state] : undefined;
  if (s && (!s.from || localDate >= s.from)) return { ...s, state };
  return { ...FEDERAL, state };
}

export interface WindowVerdict {
  allowed: boolean;
  window: Window; // the window that applied that day
  reason: 'ok' | 'too_early' | 'too_late' | 'sunday' | 'holiday';
  cite: string;
}

export function windowVerdict(state: string | null, m: LocalMoment): WindowVerdict {
  const r = rulesFor(state, m.date);
  if (r.holidaysBanned && federalHolidays(Number(m.date.slice(0, 4))).has(m.date)) return { allowed: false, window: null, reason: 'holiday', cite: r.cite };
  const w = m.dow === 0 ? r.sunday : m.dow === 6 ? r.saturday : r.weekday;
  if (!w) return { allowed: false, window: null, reason: 'sunday', cite: r.cite };
  if (m.minutes < w[0]) return { allowed: false, window: w, reason: 'too_early', cite: r.cite };
  if (m.minutes >= w[1]) return { allowed: false, window: w, reason: 'too_late', cite: r.cite };
  return { allowed: true, window: w, reason: 'ok', cite: r.cite };
}

export const fmtWindow = (w: Window): string => {
  if (!w) return 'no calls';
  const f = (x: number) => {
    const hh = Math.floor(x / 60);
    const mm = x % 60;
    const ap = hh >= 12 ? 'PM' : 'AM';
    const h12 = hh % 12 === 0 ? 12 : hh % 12;
    return `${h12}${mm ? `:${String(mm).padStart(2, '0')}` : ''} ${ap}`;
  };
  return `${f(w[0])} to ${f(w[1])}`;
};
