import { parsePhoneNumberFromString } from 'libphonenumber-js';

/** Normalise to E.164 (default region US). Returns null when the input is not a valid number. */
export function toE164(input: string | null | undefined): string | null {
  if (!input) return null;
  const p = parsePhoneNumberFromString(String(input).trim(), 'US');
  if (!p || !p.isPossible()) return null;
  return p.number;
}

/** NANP area code of an E.164 number (+1XXXNNNNNNN), else null. */
export function nanpAreaCode(e164: string): string | null {
  const m = /^\+1(\d{3})\d{7}$/.exec(e164);
  return m ? m[1]! : null;
}

/** Mask a phone number for logs: +1617***0142. */
export function maskPhone(e164: string | null | undefined): string {
  if (!e164) return '(none)';
  if (e164.length < 8) return '***';
  return e164.slice(0, 5) + '***' + e164.slice(-4);
}
