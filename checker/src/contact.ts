/**
 * The early-access form, on its own page (early-access.html). It lives apart from the checker on purpose: only this
 * page's CSP allows a request to the form service, so the pages that hold a transcript can still reach nothing but
 * their own site (security review, 25 Dec 2026). Links reach it as early-access.html?from=<label>; the label is
 * checked against a fixed list and tells the email which button was used. The form sends only what the visitor typed.
 */
import { FORM_ACCESS_KEY, FORM_ENDPOINT, track, type Label } from './config.ts';
import { el } from './dom.ts';
import { LIMITS, PLATFORMS, ROLES, VOLUMES, leadPayload, validateLead, type Lead, type LeadErrors } from './lead.ts';
import { CONTACT } from './words.ts';

const SENT_KEY = 'cr-early-access-sent';
const FROM: readonly Label[] = ['header', 'evidence', 'pricing', 'results', 'footer', 'how-it-works', 'home'];

function fromParam(): Label {
  const f = new URLSearchParams(location.search).get('from') ?? '';
  return (FROM as readonly string[]).includes(f) ? (f as Label) : 'home';
}

function field(id: string, label: string, input: HTMLElement, optional = false): HTMLElement {
  input.id = id;
  input.setAttribute('aria-describedby', `${id}-err`);
  return el('div', { class: 'cf-field' }, el('label', { for: id }, label, optional ? el('span', { class: 'opt' }, ' (optional)') : null), input, el('span', { class: 'field-error', id: `${id}-err` }));
}

function select(name: string, options: readonly string[], placeholder: string): HTMLSelectElement {
  const s = el('select', { name });
  s.append(el('option', { value: '' }, placeholder), ...options.map((o) => el('option', { value: o }, o)));
  return s;
}

export function mountEarlyAccess(root: HTMLElement): void {
  const from = fromParam();
  const form = el('form', { class: 'cf', novalidate: true });
  const name = el('input', { type: 'text', name: 'name', autocomplete: 'name', maxlength: String(LIMITS.name), required: true });
  const email = el('input', { type: 'email', name: 'email', autocomplete: 'email', maxlength: String(LIMITS.email), required: true, inputmode: 'email' });
  const company = el('input', { type: 'text', name: 'company', autocomplete: 'organization', maxlength: String(LIMITS.company), required: true });
  const role = select('role', ROLES, 'Choose one');
  role.required = true;
  const volume = select('volume', VOLUMES, 'Choose a range');
  const platforms = el(
    'fieldset',
    { class: 'cf-platforms' },
    el('legend', {}, 'Calling platform', el('span', { class: 'opt' }, ' (optional)')),
    el('div', { class: 'cf-checks' }, ...PLATFORMS.map((p) => el('label', { class: 'cf-check' }, el('input', { type: 'checkbox', name: 'platforms', value: p }), p))),
  );
  const message = el('textarea', { name: 'message', rows: '3', maxlength: String(LIMITS.message), placeholder: CONTACT.messageHint });
  // Honeypot: off-screen and skipped by keyboard and screen readers; people never fill it.
  const bot = el('input', { type: 'text', name: 'botcheck', tabindex: '-1', autocomplete: 'off', class: 'cf-hp', 'aria-hidden': 'true' });
  const status = el('p', { class: 'cf-status', role: 'status', 'aria-live': 'polite' });
  const submit = el('button', { type: 'submit', class: 'primary cf-submit' }, CONTACT.submit);

  form.append(
    el('div', { class: 'cf-grid' }, field('cf-name', 'Name', name), field('cf-email', 'Work email', email)),
    el('div', { class: 'cf-grid' }, field('cf-company', 'Company or agency', company), field('cf-role', 'You are', role)),
    platforms,
    field('cf-volume', 'AI calls per month', volume, true),
    field('cf-message', 'What would you use it for?', message, true),
    bot,
    submit,
    status,
    el('p', { class: 'cf-privacy' }, CONTACT.privacy, ' ', el('a', { href: 'privacy.html#form-privacy', target: '_blank', rel: 'noopener noreferrer' }, 'Privacy')),
  );

  const formView = el('div', { class: 'cd-view' }, el('h2', { id: 'cd-h' }, CONTACT.title), el('p', { class: 'cd-lead' }, CONTACT.lead), form);
  const doneTitle = el('h2', { tabindex: '-1' });
  const doneView = el(
    'div',
    { class: 'cd-view cd-done', hidden: true },
    el('span', { class: 'cd-check', 'aria-hidden': 'true' }),
    doneTitle,
    el('p', { class: 'cd-lead' }, CONTACT.done),
    el('a', { class: 'primary', href: './#check' }, 'Back to the free check'),
  );

  const showDone = (who: string) => {
    formView.hidden = true;
    doneView.hidden = false;
    doneTitle.textContent = who ? `Thanks, ${who}.` : 'You’re on the list.';
    doneTitle.focus();
  };

  const errors: Record<keyof LeadErrors, HTMLElement> = { name, email, company, role };

  let sending = false;
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (sending) return;
    const lead: Lead = {
      name: name.value,
      email: email.value,
      company: company.value,
      role: role.value,
      platforms: [...form.querySelectorAll<HTMLInputElement>('input[name=platforms]:checked')].map((c) => c.value),
      volume: volume.value,
      message: message.value,
      botcheck: bot.value,
    };
    const errs = validateLead(lead);
    let first: HTMLElement | null = null;
    for (const [k, input] of Object.entries(errors) as [keyof LeadErrors, HTMLElement][]) {
      const msg = errs[k] ?? '';
      form.querySelector(`#${input.id}-err`)!.textContent = msg;
      if (msg) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
      if (msg && !first) first = input;
    }
    if (first) {
      status.textContent = '';
      first.focus();
      return;
    }
    if (lead.botcheck) return showDone(''); // a bot: look normal, send nothing
    if (!FORM_ACCESS_KEY) {
      status.textContent = CONTACT.notConnected;
      status.className = 'cf-status warn';
      return;
    }
    sending = true;
    submit.disabled = true;
    submit.textContent = 'Sending…';
    status.textContent = '';
    status.className = 'cf-status';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15_000);
    try {
      const res = await fetch(FORM_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(leadPayload(lead, from, FORM_ACCESS_KEY)),
        signal: ctrl.signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      const body = (await res.json().catch(() => ({}))) as { success?: boolean };
      if (!res.ok || body.success === false) throw new Error(`status ${res.status}`);
      try {
        sessionStorage.setItem(SENT_KEY, '1');
      } catch {
        /* private mode */
      }
      track('contact_sent', { from });
      showDone(lead.name.trim().split(/\s+/)[0] ?? '');
    } catch {
      status.textContent = CONTACT.failed;
      status.className = 'cf-status bad';
    } finally {
      clearTimeout(timer);
      sending = false;
      submit.disabled = false;
      submit.textContent = CONTACT.submit;
    }
  });

  root.replaceChildren(formView, doneView);
  let sent = false;
  try {
    sent = sessionStorage.getItem(SENT_KEY) === '1';
  } catch {
    /* private mode */
  }
  if (sent) showDone('');
  track('contact_open', { from });
}
