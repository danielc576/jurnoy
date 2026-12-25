/**
 * Settings the founder fills in before the page goes live (README "Before going live").
 *
 * The early-access form posts to a form-to-email service, which emails each entry to the founder's inbox.
 * No server and no SMTP account of our own. Default: Web3Forms (free, 250 entries a month, no account:
 * enter the inbox address at web3forms.com and the access key arrives by email).
 *
 * FORM_ACCESS_KEY: the Web3Forms access key, given at build time: FORM_ACCESS_KEY=<key> node build.mjs (or put it in
 * place of the last '' below). It is public by design: it only lets visitors send to that one inbox.
 * Empty = the form shows "not connected yet" and sends nothing (fine locally, not for launch).
 * If you change FORM_ENDPOINT to another host, change connect-src in public/early-access.html's CSP (the only page
 * allowed to reach it; the checker pages allow their own site only).
 */
export const FORM_ENDPOINT = 'https://api.web3forms.com/submit';
declare const __FORM_ACCESS_KEY__: string | undefined; // set by build.mjs
export const FORM_ACCESS_KEY: string = (typeof __FORM_ACCESS_KEY__ === 'string' && __FORM_ACCESS_KEY__) || '';

/**
 * Counts the clicks we want to learn from (contact, PDF, examples). It fires a DOM event; analytics.ts forwards it to
 * Google Tag Manager when analytics is on (D21). A third-party script runs inside the page and could read a transcript,
 * so the container must only hold the GA4 tags described in analytics.ts, never tags that read page text.
 */
export const LABELS = [
  'home', 'results', 'header', 'evidence', 'pricing', 'footer', 'how-it-works',
  'example-problems.json', 'example-insurance-day.json', 'example-clean.json', 'example-roofing-ghl.json',
] as const;
export type Label = (typeof LABELS)[number];
export const EVENTS = ['contact_open', 'contact_sent', 'pdf_download', 'example_open', 'check_done', 'video_play'] as const;
/** Detail is numbers and fixed labels only, so a file name or a quote from a transcript can never be sent by mistake. */
export function track(
  event: (typeof EVENTS)[number],
  detail: Record<string, number | Label> = {},
): void {
  document.dispatchEvent(new CustomEvent('cr:track', { detail: { event, ...detail } }));
}
