/**
 * Every sentence that makes a claim, in one place (design/legal/claims-guide.md, D17). The brand is Jurnoy (P2): to
 * rename, change BRAND here and in the HTML pages.
 */
import type { CallReport } from './run.ts';

export const BRAND = 'Jurnoy';
export const TAGLINE = 'Evidence for every AI call';
export const DISCLAIMER = `${BRAND} provides records and automated checks, not legal advice.`;
/** On the free report, so it can't be passed off as a sealed record. */
export const FOOTER_NOTE = `Report on a file chosen by the user. Not checked against the calling platform; not a sealed ${BRAND} record.`;

/** Rules this check does not cover: listed on the page and the PDF so nobody reads "passed" as "lawful". */
export const NOT_COVERED = ['permission to call (consent)', 'the National Do Not Call Registry', 'state do-not-call lists', 'reassigned numbers', 'state registration'];

export const PDF_ABOUT = (rulesVersion: string, checkerVersion: string): string =>
  `About this report: automated rule checks (no AI) of the file named above, run in the user's web browser; the file was not sent to ${BRAND}. ` +
  `It does not show that the file is the platform's original record, that it was not changed, or that the call was lawful. ` +
  `"PROBLEM" means a check didn't find what it looks for; it isn't a finding that a law was broken, and "PASSED" doesn't mean the call was lawful. ` +
  `The state comes from the area code. The same file and settings give the same fingerprint and results with checker ${checkerVersion} (rules of ${rulesVersion}).`;

/** The bridge to the paid product at the bottom of the PDF. Early access, so it says "will" for nothing and claims no result. */
export const PDF_UPGRADE = {
  title: 'Want every call checked and signed automatically?',
  body: `This report can’t show the file is the platform’s original. ${BRAND}, now taking early-access requests, will check every Vapi or Retell call as it ends, keep a signed, tamper-evident record and alert you the same day a check fails.`,
  site: 'jurnoy.com',
};

/** Shown on the PDF in place of fixes when nothing needs fixing. */
export const AGENT_TIP = 'Keep the AI and recording notice in the agent’s first sentence, and after every prompt change test one call where the person says “stop calling me”.';

/** The paid product, offered under the results. Marked "early access" until it is live (claims guide). */
export const UPGRADE = {
  title: 'Every call, checked and signed automatically.',
  body: 'When early access opens, you’ll connect Vapi or Retell once. Each call will be checked the moment it ends and sealed as a signed, tamper-evident record you can show later, with an alert the same day a check fails.',
  points: ['Every call, no files', 'Signed, tamper-evident records', 'Same-day alerts'],
  button: 'Get early access',
  note: 'Taking early-access requests. Founding prices from $79 a month. Nothing is charged today.',
};

/** The early-access form (contact.ts). */
export const CONTACT = {
  eyebrow: 'Early access',
  title: 'Get signed records for every AI call',
  lead: 'Tell us about your calls and we’ll reply by email. Takes a minute.',
  messageHint: 'For example: we run outbound calls for 12 solar installers and want a signed record of each call.',
  submit: 'Request early access',
  privacy: 'We use this to reply to you and to plan what we build first. It reaches our inbox through Web3Forms, our form service. Nothing from your call check is sent.',
  done: 'We got your request and will reply by email. Meanwhile, you can keep checking calls for free.',
  failed: 'We couldn’t send your request. Check your connection and try again.',
  notConnected: 'The form isn’t connected yet, so nothing was sent.',
};

export interface Verdict {
  tone: 'bad' | 'warn' | 'good';
  headline: string;
  sub: string;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const checked = (r: CallReport) => r.rows.filter((x) => x.result === 'pass' || x.result === 'fail' || x.result === 'warn');

/** The big number: checks passed in one call, or calls with no problems in a file of several. */
export function score(reports: CallReport[]): { passed: number; total: number; label: string } {
  if (reports.length === 1) {
    const c = checked(reports[0]!);
    return { passed: c.filter((x) => x.result === 'pass').length, total: c.length, label: 'checks passed' };
  }
  return { passed: reports.filter((r) => !r.fails).length, total: reports.length, label: 'calls with no problems' };
}

export function verdict(reports: CallReport[]): Verdict {
  const notChecked = new Set<string>();
  for (const r of reports) for (const row of r.rows) if (row.result === 'not_checked') notChecked.add(row.title.toLowerCase());
  const nc = notChecked.size ? ` Not checked: ${[...notChecked].join(', ')}.` : '';
  if (reports.length === 1) {
    const r = reports[0]!;
    const c = checked(r);
    const passed = c.filter((x) => x.result === 'pass').length;
    if (r.fails) return { tone: 'bad', headline: `${plural(r.fails, 'problem', 'problems')} to fix in this call`, sub: `${passed} of ${c.length} checks passed.${nc}` };
    if (r.warns) return { tone: 'warn', headline: `No problems found. ${plural(r.warns, 'thing', 'things')} to improve.`, sub: `${passed} of ${c.length} checks passed.${nc}` };
    return { tone: 'good', headline: 'No problems found in this call', sub: `All ${c.length} checks passed.${nc}` };
  }
  const bad = reports.filter((r) => r.fails).length;
  const warn = reports.filter((r) => !r.fails && r.warns).length;
  if (bad) return { tone: 'bad', headline: `${bad} of ${reports.length} calls have problems to fix`, sub: `${plural(reports.length - bad - warn, 'call', 'calls')} passed every check we could run.${nc}` };
  if (warn) return { tone: 'warn', headline: `No problems found in ${reports.length} calls. Some things to improve.`, sub: `${plural(reports.length - warn, 'call', 'calls')} passed every check we could run.${nc}` };
  return { tone: 'good', headline: `No problems found in ${reports.length} calls`, sub: `Every call passed every check we could run.${nc}` };
}
