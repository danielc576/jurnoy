/**
 * The early-access form, without the DOM: field rules, validation and the message we send.
 * Kept pure so tests can check it. Nothing here may read the transcript or the report: the form sends only what the
 * visitor typed plus a fixed label for the button they clicked.
 */
import type { Label } from './config.ts';

export const ROLES = ['AI-calling agency', 'Business with its own AI caller', 'Platform or software company', 'Other'] as const;
export const PLATFORMS = ['Vapi', 'Retell', 'GoHighLevel', 'Bland', 'Synthflow', 'Other'] as const;
export const VOLUMES = ['Under 1,000', '1,000 to 10,000', '10,000 to 100,000', 'Over 100,000', 'Not calling yet'] as const;

export interface Lead {
  name: string;
  email: string;
  company: string;
  role: string;
  platforms: string[];
  volume: string;
  message: string;
  /** Honeypot: hidden from people; bots fill it. */
  botcheck: string;
}

export type LeadErrors = Partial<Record<'name' | 'email' | 'company' | 'role', string>>;

export const LIMITS = { name: 100, email: 254, company: 120, message: 1500 } as const;

// Practical check, not RFC 5322: one @, a dot in the domain, no spaces.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Removes control characters. Single-line fields (everything but the message) also lose line breaks and tabs, since
 * the company goes into the email subject and a direct POST, unlike a browser text box, can contain them. */
export function clean(s: string, max: number, multiline = false): string {
  const t = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  return (multiline ? t : t.replace(/[\r\n\t]+/g, ' ')).trim().slice(0, max);
}

export function validateLead(l: Lead): LeadErrors {
  const e: LeadErrors = {};
  if (!clean(l.name, LIMITS.name)) e.name = 'Enter your name.';
  const email = clean(l.email, LIMITS.email);
  if (!email) e.email = 'Enter your work email.';
  else if (!EMAIL.test(email)) e.email = 'Check the email address.';
  if (!clean(l.company, LIMITS.company)) e.company = 'Enter your company or agency.';
  if (!(ROLES as readonly string[]).includes(l.role)) e.role = 'Choose one.';
  return e;
}

/** The JSON body for the form service. Only known fields, trimmed and capped; unknown platform or volume values are dropped. */
export function leadPayload(l: Lead, from: Label, accessKey: string): Record<string, string> {
  const name = clean(l.name, LIMITS.name);
  const company = clean(l.company, LIMITS.company);
  const platforms = l.platforms.filter((p) => (PLATFORMS as readonly string[]).includes(p));
  const volume = (VOLUMES as readonly string[]).includes(l.volume) ? l.volume : '';
  return {
    access_key: accessKey,
    subject: `Early access request: ${company}`,
    from_name: 'Jurnoy website',
    name,
    email: clean(l.email, LIMITS.email),
    company,
    role: l.role,
    platforms: platforms.join(', ') || 'Not given',
    ai_calls_per_month: volume || 'Not given',
    message: clean(l.message, LIMITS.message, true) || '(none)',
    button: from,
    botcheck: l.botcheck ? 'true' : '',
  };
}
