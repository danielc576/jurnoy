/**
 * Google Tag Manager (D21). Loaded on pages with a script, only when all of these hold:
 *  - the page is served over https from jurnoy.com (never localhost, forks or previews);
 *  - the device's time zone is known and not European or UTC (we show no consent banner, so we don't measure EEA/UK/Swiss
 *    visitors; privacy-hardened browsers report UTC);
 *  - the browser sends neither Global Privacy Control nor Do Not Track.
 * Ads storage and ads personalisation are always denied. The only events we push are the fixed names, labels and counts
 * from track() in config.ts, checked again here at run time: never a file name, a phone number or words from a transcript.
 *
 * The transcript itself is protected by lockToSite(): before the checker reads a visitor's own file, or as soon as the
 * paste box opens, it adds a second security policy that lets the page reach only this site. Policies only add up, so from
 * then on neither Google's script nor anything else on the page can send data to Google or anywhere else.
 *
 * Container rules (tagmanager.google.com): only the Google tag and one GA4 event tag on a custom-event trigger. The page
 * also blocks, from our side, the container features that can read page text: Custom HTML, custom JavaScript and templates,
 * DOM-element and auto-event variables, click, link, form and visibility triggers. A container edit can't undo that list.
 */
import { EVENTS, LABELS } from './config.ts';

declare const __GTM_ID__: string | undefined; // set by build.mjs from GTM_ID
const GTM_ID: string = (typeof __GTM_ID__ === 'string' && __GTM_ID__) || '';
const HOSTS = new Set(['jurnoy.com', 'www.jurnoy.com']);

type W = Window & { dataLayer?: unknown[]; trustedTypes?: { createPolicy: (name: string, rules: object) => { createScriptURL: (u: string) => unknown } } };

/** EU/EEA/UK/Swiss time zones, including outlying regions, legacy names, and UTC (hidden zone). Conservative on purpose. */
const SKIP_ZONES =
  /^(Europe\/|Atlantic\/(Reykjavik|Faroe|Faeroe|Madeira|Azores|Canary)$|Arctic\/Longyearbyen$|Asia\/(Nicosia|Famagusta)$|Africa\/Ceuta$|America\/(Guadeloupe|Martinique|Cayenne|Marigot|St_Barthelemy)$|Indian\/(Reunion|Mayotte)$|(CET|EET|WET|MET|UTC|UCT|GMT|Zulu|Universal|Greenwich)$|Etc\/)/;

export function analyticsAllowed(loc: { protocol: string; hostname: string }, timeZone: string, gpc: unknown, dnt: unknown = null): boolean {
  if (!/^GTM-[A-Z0-9]{4,12}$/.test(GTM_ID)) return false;
  if (loc.protocol !== 'https:' || !HOSTS.has(loc.hostname)) return false;
  if (!timeZone || SKIP_ZONES.test(timeZone)) return false;
  return gpc !== true && dnt !== '1';
}

const EVENT_SET = new Set<string>(EVENTS);
const LABEL_SET = new Set<string>(LABELS);
const KEYS = new Set(['file', 'from', 'calls', 'problems']);

/** Only known events, known keys, known labels and whole numbers 0 to 100,000 get through. */
export function cleanEvent(d: Record<string, unknown>): Record<string, string | number> | null {
  if (typeof d.event !== 'string' || !EVENT_SET.has(d.event)) return null;
  const out: Record<string, string | number> = { event: d.event };
  for (const [k, v] of Object.entries(d)) {
    if (!KEYS.has(k)) continue;
    if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100000) out[k] = v;
    else if (typeof v === 'string' && LABEL_SET.has(v)) out[k] = v;
  }
  return out;
}

let dl: unknown[] | null = null; // set only when GTM was loaded
let started = false;
let locked: Promise<void> | null = null;

export function startAnalytics(): void {
  if (started) return;
  started = true;
  try {
    let tz = '';
    try {
      tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch {
      /* unknown time zone: no analytics */
    }
    const w = window as W;
    if (!analyticsAllowed(location, tz, (navigator as Navigator & { globalPrivacyControl?: unknown }).globalPrivacyControl, navigator.doNotTrack)) return;

    const layer = (w.dataLayer = w.dataLayer || []);
    const gtag = function (..._args: unknown[]) {
      // eslint-disable-next-line prefer-rest-params
      layer.push(arguments); // Google's tags read the Arguments object, not an array
    };
    gtag('consent', 'default', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'granted' });
    gtag('set', 'ads_data_redaction', true);
    layer.push({
      'gtm.blocklist': ['customScripts', 'sandboxedScripts', 'customPixels', 'nonGoogleScripts', 'nonGooglePixels', 'nonGoogleIframes', 'html', 'img', 'jsm', 'j', 'd', 'aev', 'vis', 'evl', 'cl', 'lcl', 'fsl'],
    });
    layer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });

    document.addEventListener('cr:track', (e) => {
      const out = cleanEvent((e as CustomEvent<Record<string, unknown>>).detail || {});
      if (out && !locked) layer.push(out);
    });

    const url = `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(GTM_ID)}`;
    const s = document.createElement('script');
    s.async = true;
    const tt = w.trustedTypes;
    // The pages require Trusted Types for script URLs; this policy only ever allows the one GTM address.
    const src = tt
      ? tt.createPolicy('jurnoy-gtm', { createScriptURL: (u: string) => { if (u !== url) throw new TypeError('blocked script URL'); return u; } }).createScriptURL(url)
      : url;
    (s as unknown as { src: unknown }).src = src;
    document.head.appendChild(s);
    dl = layer;
  } catch {
    /* analytics must never stop the page */
  }
}

/**
 * Cuts the page off from everything but this site, for the rest of the visit. Called before a visitor's own file is read
 * when the visitor reaches for a file, when the paste box opens and when they type into the results' details. If analytics is on, it first lets one "file_open" event go out (up to 1.5 seconds).
 */
export function lockToSite(source: 'file' | 'paste' | 'details'): Promise<void> {
  if (locked) return locked;
  locked = new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      try {
        const m = document.createElement('meta');
        m.httpEquiv = 'Content-Security-Policy';
        m.content = "connect-src 'self'; img-src 'self'; script-src 'self'; frame-src 'none'; form-action 'none'";
        m.dataset.lock = '1';
        document.head.appendChild(m);
      } catch {
        /* the page's own policy still applies */
      }
      resolve();
    };
    if (!dl) return finish();
    try {
      dl.push({ event: 'file_open', source, eventCallback: finish, eventTimeout: 1500 });
    } catch {
      /* fall through to the timer */
    }
    setTimeout(finish, 1800);
  });
  return locked;
}
