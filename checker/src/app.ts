/**
 * The free checker page. Everything runs here, in the visitor's browser: the file is read, checked and turned into a
 * PDF without any request leaving the page (the CSP allows same-origin requests only, for the example files).
 */
import { sha256Hex } from '@cr/core';
import { buildFixes, type Fix } from './fixes.ts';
import { loadInput, MAX_BYTES, SOURCE_NAME, type Source, type UploadedCall } from './load.ts';
import { checkCalls, DEFAULT_OPTIONS, TITLES, fmtS, type CallReport, type Options, type Result, type Row } from './run.ts';
import { track, type Label } from './config.ts';
import { lockToSite, startAnalytics } from './analytics.ts';

startAnalytics();
import { el, type Child } from './dom.ts';
import { DISCLAIMER, NOT_COVERED, UPGRADE, score, verdict } from './words.ts';

interface Loaded {
  name: string;
  text: string;
  bytes: number;
  sha256: string;
  agentLabel?: string;
  calls: UploadedCall[];
}

let current: Loaded | null = null;
let options: Options = { ...DEFAULT_OPTIONS };

// ---------- tiny DOM helpers (no innerHTML anywhere) ----------

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function show(view: 'home' | 'speakers' | 'results') {
  for (const v of ['home', 'speakers', 'results']) $(v).hidden = v !== view;
  window.scrollTo({ top: 0 });
}

function showError(msg: string) {
  const box = $('error');
  box.replaceChildren(el('strong', {}, 'We couldn’t check that file. '), msg);
  box.hidden = false;
  show('home');
  box.focus();
}

// ---------- input ----------

async function fromFile(file: File) {
  if (file.size > MAX_BYTES) return showError('The file is larger than 20 MB.');
  await lockToSite('file'); // from here on the page can reach only this site (D21)
  options = { ...options, to: '', startedAt: '' }; // a number or time typed for the last file must not apply to this one
  const buf = new Uint8Array(await file.arrayBuffer());
  const text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  start({ name: file.name, text, bytes: buf.length, sha256: sha256Hex(buf), calls: [] });
}

async function fromPaste(text: string) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX_BYTES) return showError('The text is larger than 20 MB.');
  await lockToSite('paste'); // from here on the page can reach only this site (D21)
  options = { ...options, to: '', startedAt: '' };
  start({ name: 'Pasted transcript', text, bytes: bytes.length, sha256: sha256Hex(bytes), calls: [] });
}

async function fromExample(file: string) {
  track('example_open', { file: file as Label }); // file names come from the fixed example list
  try {
    const res = await fetch(`samples/${file}`);
    if (!res.ok) throw new Error(String(res.status));
    const buf = new Uint8Array(await res.arrayBuffer());
    options = { ...DEFAULT_OPTIONS };
    start({ name: `${file} (example, fictional)`, text: new TextDecoder().decode(buf), bytes: buf.length, sha256: sha256Hex(buf), calls: [] });
  } catch {
    showError('The example didn’t load. Refresh the page and try again.');
  }
}

function start(l: Loaded) {
  $('error').hidden = true;
  let r: ReturnType<typeof loadInput>;
  try {
    r = loadInput(l.text, l.agentLabel ? { agentLabel: l.agentLabel } : {});
  } catch {
    return showError('Something in this file stopped the checker. Try copying just the transcript text and pasting it.');
  }
  if (r.speakers) return askSpeaker(l, r.speakers);
  if (r.error || !r.calls.length) return showError(r.error ?? 'We couldn’t find a call in this file.');
  current = { ...l, calls: r.calls };
  if (location.hash !== '#results') history.pushState(null, '', '#results');
  try {
    render();
  } catch {
    showError('Something in this file stopped the checker. Try copying just the transcript text and pasting it.');
  }
}

function askSpeaker(l: Loaded, speakers: string[]) {
  const list = $('speaker-list');
  list.replaceChildren(
    ...speakers.map((s) => {
      const b = el('button', { type: 'button', class: 'choice' }, s);
      b.addEventListener('click', () => start({ ...l, agentLabel: s }));
      return b;
    }),
  );
  show('speakers');
  list.querySelector('button')?.focus();
}

// ---------- results ----------

const ICON: Record<Result, string> = { pass: '✓', fail: '✕', warn: '!', not_needed: '–', not_checked: '?', stated: 'i' };
const SR: Record<Result, string> = { pass: 'Passed', fail: 'Problem', warn: 'Could be better', not_needed: 'Not needed', not_checked: 'Not checked', stated: 'Stated by you' };

function rowItem(r: Row): HTMLLIElement {
  return el(
    'li',
    { class: `row ${r.result}` },
    el('span', { class: 'icon', 'aria-hidden': 'true' }, ICON[r.result]),
    el(
      'div',
      {},
      el('span', { class: 'sr' }, `${SR[r.result]}: `),
      el('strong', {}, r.title),
      el('p', {}, r.detail),
      ...r.quotes.map((q) => el('blockquote', {}, el('span', { class: 'at' }, `${fmtS(q.at_s)} ${q.who === 'agent' ? 'Agent' : 'Customer'}`), ` “${q.text}”`)),
      r.rule ? el('p', { class: 'rule' }, `Rule behind this check: ${r.rule}`) : null,
    ),
  );
}

function fixCard(f: Fix, i: number, multi: boolean): HTMLElement {
  const copy = el('button', { type: 'button', class: 'copy' }, 'Copy');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(f.paste ?? '');
      copy.textContent = 'Copied';
    } catch {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(paste);
      sel?.removeAllRanges();
      sel?.addRange(range);
      copy.textContent = 'Press Ctrl+C';
    }
    setTimeout(() => (copy.textContent = 'Copy'), 2500);
  });
  const paste = el('div', { class: 'paste' }, f.paste ?? '');
  return el(
    'article',
    { class: 'fix' },
    el('h3', {}, el('span', { class: 'n', 'aria-hidden': 'true' }, String(i + 1)), f.title),
    el('p', { class: 'how' }, f.how),
    el('div', { class: 'pastebox' }, paste, copy),
    el('ul', { class: 'why' }, ...f.checks.map((c) => el('li', {}, el('strong', {}, `${titleFor(c.id)}${multi ? ` (${c.calls} ${c.calls === 1 ? 'call' : 'calls'})` : ''}: `), c.why))),
  );
}

const titleFor = (id: Row['id']) => TITLES[id];
let lastReports: CallReport[] = [];

function when(iso: string | null): string {
  if (!iso) return 'time unknown';
  return new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
}

function render() {
  if (!current) return;
  const reports = checkCalls(current.calls, options);
  lastReports = reports;
  const source: Source | null = current.calls[0]?.source ?? null;
  const fixes = buildFixes(reports, source, { recorded: options.recorded, sales: options.callType === 'sales' });
  const v = verdict(reports);
  const multi = reports.length > 1;
  const checkedAt = new Date().toISOString();

  const back = el('button', { type: 'button', class: 'linkish' }, 'Check another call');
  back.addEventListener('click', () => history.back());

  const h1 = el('h1', { tabindex: '-1' }, v.headline);
  const pdf = el('button', { type: 'button', class: 'primary big' }, 'Download PDF report');
  pdf.addEventListener('click', () => downloadPdf(pdf, reports, fixes, checkedAt));
  track('check_done', { calls: reports.length, problems: reports.reduce((n, r) => n + r.fails, 0) });

  const sourceLine = `${source ? SOURCE_NAME[source] : 'File'} · ${current.name}${multi ? ` · ${reports.length} calls` : ''}`;
  const timing = current.calls.some((c) => c.timing === 'estimated') ? el('p', { class: 'small' }, 'This file has no timestamps, so times are estimated from word count.') : null;

  const sc = score(reports);
  const body: Child[] = [
    el(
      'div',
      { class: `summary ${v.tone}` },
      ring(sc.passed, sc.total, sc.label),
      el('div', {}, h1, el('p', {}, v.sub), el('p', { class: 'small' }, sourceLine), timing, el('div', { class: 'actions' }, pdf, back)),
    ),
  ];
  if (fixes.length) {
    body.push(
      el('div', { class: 'section-h' }, el('h2', {}, fixes.length === 1 ? 'The fix for your agent' : `${fixes.length} fixes for your agent`)),
      ...fixes.map((f, i) => fixCard(f, i, multi)),
    );
  }
  body.push(upgradeCard());
  if (!multi) {
    body.push(el('div', { class: 'section-h' }, el('h2', {}, 'Every check')), el('ul', { class: 'checks' }, ...reports[0]!.rows.map(rowItem)));
  } else {
    body.push(
      el('div', { class: 'section-h' }, el('h2', {}, 'Every call')),
      ...reports.map((r) => {
        const label = `Call ${r.index + 1} · ${r.to ?? 'number unknown'} · ${when(r.startedAt)} · ${r.fails ? `${r.fails} ${r.fails === 1 ? 'problem' : 'problems'}` : 'no problems'}`;
        return el('details', { class: `call ${r.fails ? 'bad' : 'good'}` }, el('summary', {}, label), el('ul', { class: 'checks' }, ...r.rows.map(rowItem)));
      }),
    );
  }
  body.push(
    el('p', { class: 'not-covered' }, el('strong', {}, 'Not covered by this check: '), `${NOT_COVERED.join(', ')}.`),
    detailsForm(!multi),
    el('p', { class: 'disclaimer' }, `${DISCLAIMER} This page checks only the file you gave it; it can’t show that the file is the platform’s original record.`),
  );
  if (current.name.includes('(example')) body.push(exampleChips(current.name));
  $('results').replaceChildren(...body.filter((c): c is Node | string => !!c));
  show('results');
  h1.focus();
}

const SVG = 'http://www.w3.org/2000/svg';
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The score ring: fills and counts up once, unless the visitor asked for less motion. */
function ring(passed: number, total: number, label: string): HTMLElement {
  const r = 54;
  const c = 2 * Math.PI * r;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 132 132');
  svg.setAttribute('aria-hidden', 'true');
  const circle = (cls: string) => {
    const k = document.createElementNS(SVG, 'circle');
    for (const [a, v] of Object.entries({ cx: '66', cy: '66', r: String(r), fill: 'none', 'stroke-width': '12', 'stroke-linecap': 'round', class: cls })) k.setAttribute(a, v);
    return k;
  };
  const base = circle('track');
  const arc = circle('arc');
  const frac = total ? passed / total : 0;
  arc.setAttribute('stroke-dasharray', String(c));
  arc.setAttribute('stroke-dashoffset', String(c));
  svg.append(base, arc);
  const num = el('b', {}, reducedMotion() ? String(passed) : '0');
  const box = el('div', { class: 'ring', role: 'img', 'aria-label': `${passed} of ${total} ${label}` }, svg, el('div', { class: 'num', 'aria-hidden': 'true' }, el('span', {}, num, `/${total}`), el('small', {}, label)));
  const end = String(c * (1 - (frac > 0 && frac < 0.04 ? 0.04 : frac)));
  if (reducedMotion()) arc.setAttribute('stroke-dashoffset', end);
  else {
    requestAnimationFrame(() => requestAnimationFrame(() => arc.setAttribute('stroke-dashoffset', end)));
    const t0 = performance.now();
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / 900);
      num.textContent = String(Math.round(passed * (1 - Math.pow(1 - k, 3))));
      if (k < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  return box;
}

function upgradeCard(): HTMLElement {
  const note = el('p', { class: 'tiny' }, UPGRADE.note);
  return el(
    'section',
    { class: 'upgrade', 'aria-labelledby': 'up-h' },
    el('h2', { id: 'up-h' }, UPGRADE.title),
    el('p', {}, UPGRADE.body),
    el('ul', {}, ...UPGRADE.points.map((p) => el('li', {}, p))),
    // A new tab, so the report stays open here; this page's CSP never allows the form service (only early-access.html does).
    el('div', { class: 'row-cta' }, el('a', { class: 'primary light', href: 'early-access.html?from=results', target: '_blank', rel: 'noopener' }, UPGRADE.button), note),
  );
}

const EXAMPLES: [string, string, 'bad' | 'good'][] = [
  ['example-problems.json', 'Solar sales call', 'bad'],
  ['example-insurance-day.json', 'Insurance agency, 6 calls', 'bad'],
  ['example-clean.json', 'Dental reminder', 'good'],
  ['example-roofing-ghl.json', 'Roofing follow-up', 'good'],
];

function exampleChips(currentName: string): HTMLElement {
  const chips = EXAMPLES.filter(([f]) => !currentName.startsWith(f)).map(([f, label, tone]) => {
    const b = el('button', { type: 'button', class: 'chip' }, el('span', { class: `dot ${tone}`, 'aria-hidden': 'true' }), label);
    b.addEventListener('click', () => fromExample(f));
    return b;
  });
  return el('div', { class: 'again' }, el('p', {}, 'Try another example'), el('div', { class: 'chips' }, ...chips));
}

function detailsForm(single: boolean): HTMLElement {
  const f = el('form', { class: 'details-form', novalidate: true });
  f.addEventListener('focusin', () => void lockToSite('details'), { once: true }); // a real number or ID may be typed here (D21)
  const field = (label: string, input: HTMLElement, hint?: string) => el('label', { class: 'field' }, el('span', {}, label), input, hint ? el('span', { class: 'hint' }, hint) : null);
  const biz = el('input', { type: 'text', name: 'biz', autocomplete: 'organization', value: options.businessName, placeholder: lastReports[0]?.business ?? 'Business name' });
  const to = el('input', { type: 'tel', name: 'to', value: options.to, placeholder: '+1 617 555 0142' });
  const at = el('input', { type: 'datetime-local', name: 'at', value: options.startedAt ? toLocalInput(options.startedAt) : '' });
  const sales = el('input', { type: 'radio', name: 'type', value: 'sales', checked: options.callType === 'sales' });
  const service = el('input', { type: 'radio', name: 'type', value: 'service', checked: options.callType === 'service' });
  const rec = el('input', { type: 'checkbox', name: 'rec', checked: options.recorded });
  const cs = el('input', { type: 'text', name: 'consent', value: options.consentSource, placeholder: 'e.g. a lead certificate ID or the web form address' });
  const cd = el('input', { type: 'date', name: 'cdate', value: options.consentDate });
  const missingTime = single && lastReports[0]?.rows.find((r) => r.id === 'calling_hours')?.result === 'not_checked';
  f.append(
    ...[
    field('Business name', biz, 'The name your business is registered under.'),
    single ? field('Number called', to, missingTime ? 'Needed to check calling hours.' : undefined) : null,
    single ? field('Date and time of the call (your time zone)', at) : null,
    el('fieldset', {}, el('legend', {}, 'Type of call'), el('label', { class: 'inline' }, sales, ' Sales or marketing'), el('label', { class: 'inline' }, service, ' Not a sales call (reminders, service)')),
    el('label', { class: 'inline' }, rec, ' The call was recorded or transcribed'),
    field('Where did the person agree to be called?', cs, 'We can’t check this. It goes on the report as “stated by you”.'),
    field('Date they agreed', cd),
    el('button', { type: 'submit', class: 'secondary' }, 'Check again'),
    ].filter((n): n is NonNullable<typeof n> => !!n),
  );
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    let startedAt = '';
    if (at.value) {
      const d = new Date(at.value);
      if (!isNaN(d.getTime())) startedAt = d.toISOString();
    }
    options = {
      businessName: biz.value.trim().slice(0, 120),
      to: to.value.trim().slice(0, 40),
      startedAt,
      callType: service.checked ? 'service' : 'sales',
      recorded: rec.checked,
      consentSource: cs.value.trim().slice(0, 300),
      consentDate: cd.value,
    };
    render();
  });
  const open = missingTime || !!options.businessName || !!options.consentSource;
  return el('details', { class: 'more', open }, el('summary', {}, 'Add details for a fuller check (optional)'), f);
}

function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function downloadPdf(btn: HTMLButtonElement, reports: CallReport[], fixes: Fix[], checkedAt: string) {
  if (!current) return;
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Making the PDF…';
  try {
    track('pdf_download', { calls: reports.length });
    const { makePdf } = await import('./pdf.ts');
    const bytes = await makePdf({ fileName: current.name, sha256: current.sha256, bytes: current.bytes, checkedAt, reports, fixes, options, ...(current.agentLabel ? { agentLabel: current.agentLabel } : {}) });
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
    const a = el('a', { href: url, download: `ai-call-check-${checkedAt.slice(0, 10)}.pdf` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } catch {
    showError('The PDF couldn’t be made. Try again, or use another browser.');
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

// ---------- wiring ----------

function init() {
  const input = $<HTMLInputElement>('file');
  input.addEventListener('change', () => {
    const f = input.files?.[0];
    if (f) fromFile(f);
    input.value = '';
  });
  const zone = $('drop');
  // Lock as soon as the visitor reaches for a file, before the chooser opens or the file lands (D21).
  for (const ev of ['pointerdown', 'keydown', 'dragenter'] as const) zone.addEventListener(ev, () => void lockToSite('file'), { once: true });
  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    zone.classList.add('over');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('over');
    const f = e.dataTransfer?.files?.[0];
    if (f) fromFile(f);
  });
  $('paste-toggle').addEventListener('click', async () => {
    const box = $('paste-box');
    const area = $<HTMLTextAreaElement>('paste');
    box.hidden = !box.hidden;
    if (box.hidden) return;
    area.readOnly = true; // nothing can be pasted until the page is cut off from everything but this site (D21)
    await lockToSite('paste');
    area.readOnly = false;
    area.focus();
  });
  $('paste-go').addEventListener('click', () => {
    const t = $<HTMLTextAreaElement>('paste').value;
    if (t.trim()) fromPaste(t);
  });
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-example]')) b.addEventListener('click', () => fromExample(b.dataset.example!));
  document.querySelector('video')?.addEventListener('play', () => track('video_play'), { once: true });
  $('speaker-back').addEventListener('click', () => show('home'));
  window.addEventListener('popstate', () => {
    if (location.hash !== '#results') show('home');
    else if (current) render();
  });
  if (location.hash === '#results') history.replaceState(null, '', location.pathname);
}

init();
