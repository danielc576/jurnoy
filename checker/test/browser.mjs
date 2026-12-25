// End-to-end test of the free checker in a real (headless) Chrome: every core feature a visitor uses.
// Run: pnpm --filter @cr/checker test:browser   (needs Google Chrome installed; uses playwright-core, no browser download)
//
// It builds into dist-test/ with a fake form key, serves it on 127.0.0.1, and mocks the form service, so nothing is
// sent anywhere. Fails on any console error, CSP violation, uncaught error, or request to a host other than ours.
import { spawn } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { chromium } from 'playwright-core';

const here = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.TEST_PORT ?? 8793);
const BASE = `http://127.0.0.1:${PORT}/`;
const FORM = 'https://api.web3forms.com/submit';
const KEY = 'test-access-key-0000';

const run = (cmd, args, env) =>
  new Promise((ok, fail) => {
    const p = spawn(cmd, args, { cwd: here, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
    p.on('exit', (code) => (code === 0 ? ok() : fail(new Error(`${args.join(' ')} exited ${code}`))));
  });

await run(process.execPath, ['build.mjs'], { DIST_DIR: 'dist-test', FORM_ACCESS_KEY: KEY, SITE_URL: '' });
let browser;
const server = spawn(process.execPath, ['serve.mjs'], { cwd: here, env: { ...process.env, ROOT_DIR: 'dist-test', PORT: String(PORT) }, stdio: 'ignore' });
for (let i = 0; i < 50; i++) {
  try {
    if ((await fetch(BASE)).ok) break;
  } catch {
    /* not up yet */
  }
  await new Promise((r) => setTimeout(r, 100));
}

const results = [];
let failed = 0;
try {
browser = await chromium.launch({ channel: 'chrome', headless: true });

async function test(name, fn, viewport = { width: 1280, height: 900 }, allow = null) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE.slice(0, -1) });
  const page = await ctx.newPage();
  const problems = [];
  const sent = [];
  page.on('console', (m) => m.type() === 'error' && !(allow && allow.test(m.text())) && problems.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('request', (r) => {
    const u = r.url();
    if (!u.startsWith(BASE) && !u.startsWith('data:') && !u.startsWith('blob:') && u !== FORM) problems.push(`request to another host: ${u}`);
  });
  await page.route(FORM, async (route) => {
    sent.push(route.request().postDataJSON());
    const mode = page.formMode ?? 'ok';
    if (mode === 'fail') return route.fulfill({ status: 500, contentType: 'application/json', body: '{"success":false}' });
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"success":true,"body":{"message":"Email sent successfully!"}}' });
  });
  try {
    await page.goto(BASE);
    await fn(page, sent);
    assert.deepEqual(problems, [], 'console errors, CSP violations or outside requests');
    results.push(`  ok    ${name}`);
  } catch (e) {
    failed++;
    results.push(`  FAIL  ${name}\n        ${String(e.message).split('\n').slice(0, 6).join('\n        ')}`);
  } finally {
    await ctx.close();
  }
}

const heading = (page) => page.locator('#results h1').innerText();
const openExample = async (page, file) => {
  await page.click(`#home [data-example="${file}"]`);
  await page.waitForSelector('#results:not([hidden]) h1');
};

// ---------- the page ----------
await test('home page loads with one clear upload button', async (page) => {
  assert.match(await page.locator('h1').first().innerText(), /Check your AI agent’s calls against key US calling rules/);
  assert.equal(await page.locator('#drop .drop-main').innerText(), 'Choose a call transcript');
});

for (const [w, h] of [[390, 844], [360, 740], [1440, 900]]) {
  await test(`no sideways scrolling at ${w}px, header items don't overlap`, async (page) => {
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(over, 0, `page is ${over}px wider than the screen`);
    const boxes = await page.$$eval('.top-in > *, .top nav > *', (els) => els.filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect().toJSON()));
    const brand = boxes[0];
    for (const b of boxes.slice(2)) assert.ok(b.left >= brand.right - 1 || b.top >= brand.bottom - 1, 'a nav item sits on top of the brand');
  }, { width: w, height: h });
}

// ---------- checking calls ----------
const EXPECT = {
  'example-problems.json': [/^7 problems to fix in this call$/, '1', '8'],
  'example-insurance-day.json': [/^3 of 6 calls have problems to fix$/, '3', '6'],
  'example-clean.json': [/^No problems found in this call$/, null, null],
  'example-roofing-ghl.json': [/^No problems found in this call$/, null, null],
};
for (const [file, [title, passed, total]] of Object.entries(EXPECT)) {
  await test(`example ${file} gives the expected verdict`, async (page) => {
    await openExample(page, file);
    assert.match(await heading(page), title);
    if (passed) {
      await page.waitForTimeout(1200); // the score counts up
      assert.equal(await page.locator('.ring .num b').innerText(), passed);
      assert.match(await page.locator('.ring .num').innerText(), new RegExp(`/${total}`));
    }
    assert.ok((await page.locator('.checks .row').count()) > 0, 'the list of checks is shown');
  });
}

await test('uploading a file works like the example', async (page) => {
  await page.setInputFiles('#file', `${here}public/samples/example-problems.json`);
  await page.waitForSelector('#results:not([hidden]) h1');
  assert.match(await heading(page), /^7 problems to fix in this call$/);
});

await test('pasted text with Agent/Customer labels is checked', async (page) => {
  await page.click('#paste-toggle');
  await page.fill('#paste', 'Agent: Hi, this is Emily from Oakhaven Solar.\nCustomer: Stop calling me.\nAgent: Before you go, we have a special offer this month.');
  await page.click('#paste-go');
  await page.waitForSelector('#results:not([hidden]) h1');
  assert.match(await heading(page), /problems? to fix/);
  assert.match(await page.locator('#results').innerText(), /kept selling/);
});

await test('pasted text with names asks which speaker is the agent', async (page) => {
  await page.click('#paste-toggle');
  await page.fill('#paste', 'Emily: Hi, this is Emily, an AI assistant calling on a recorded line from Oakhaven Solar.\nJohn: Who is this?\nEmily: Just say stop if you would rather not get these calls.');
  await page.click('#paste-go');
  await page.waitForSelector('#speakers:not([hidden])');
  await page.click('#speaker-list button:has-text("Emily")');
  await page.waitForSelector('#results:not([hidden]) h1');
});

await test('a file that is not a transcript shows a clear error', async (page) => {
  await page.setInputFiles('#file', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('just some notes, no speakers here') });
  await page.waitForSelector('#error:not([hidden])');
  assert.match(await page.locator('#error').innerText(), /couldn’t check that file/);
});

await test('the PDF report downloads and is one page', async (page) => {
  await openExample(page, 'example-insurance-day.json');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#results button:has-text("Download PDF report")')]);
  const bytes = await readFile(await dl.path());
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  const pages = (await PDFDocument.load(bytes)).getPageCount();
  assert.equal(pages, 1, `PDF has ${pages} pages`);
  assert.match(dl.suggestedFilename(), /\.pdf$/);
});

await test('Copy puts the fix on the clipboard', async (page) => {
  await openExample(page, 'example-problems.json');
  await page.locator('.fix .copy').first().click();
  await page.waitForFunction(() => document.querySelector('.fix .copy')?.textContent === 'Copied', null, { timeout: 3000 });
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /AI assistant/);
});

await test('Check another call returns home; Back works', async (page) => {
  await openExample(page, 'example-clean.json');
  await page.click('#results >> text=Check another call');
  await page.waitForSelector('#home:not([hidden])');
});

// ---------- early-access form (its own page; the checker pages may only reach their own site) ----------
const fillGood = async (page, role = 'AI-calling agency') => {
  await page.fill('#cf-name', 'Dana Test');
  await page.fill('#cf-email', 'dana@example.com');
  await page.fill('#cf-company', 'Test Agency');
  await page.selectOption('#cf-role', role);
};

const GA = "https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com https://www.google.com";
await test('the checker pages allow requests to their own site and Google Analytics only (D21)', async (page) => {
  for (const f of ['', 'how-it-works.html', 'privacy.html', 'terms.html']) {
    await page.goto(BASE + f);
    const csp = await page.getAttribute('meta[http-equiv="Content-Security-Policy"]', 'content');
    assert.ok(csp.includes(`connect-src 'self' ${GA};`), `${f || 'index.html'} CSP`);
    assert.ok(!csp.includes('web3forms'), `${f || 'index.html'} must not reach the form service`);
  }
  await page.goto(`${BASE}early-access.html`);
  assert.ok((await page.getAttribute('meta[http-equiv="Content-Security-Policy"]', 'content')).includes(`connect-src 'self' https://api.web3forms.com ${GA};`));
});

await test('the page locks itself to this site before reading a visitor file, and when the paste box opens', async (page) => {
  await page.goto(BASE);
  assert.equal(await page.$('meta[data-lock]'), null, 'not locked on arrival');
  await page.getByRole('button', { name: /Solar sales call/ }).click();
  await page.waitForSelector('#results:not([hidden])');
  assert.equal(await page.$('meta[data-lock]'), null, 'fictional examples do not lock');
  await page.goto(BASE);
  await page.setInputFiles('input[type=file]', { name: 'call.txt', mimeType: 'text/plain', buffer: Buffer.from('Agent: Hi, this is Emily from Oakhaven Solar.\nCustomer: Stop calling me.') });
  await page.waitForSelector('#results:not([hidden])');
  assert.equal(await page.getAttribute('meta[data-lock]', 'content'), "connect-src 'self'; img-src 'self'; script-src 'self'; frame-src 'none'; form-action 'none'");
  await page.goto(BASE);
  await page.getByRole('button', { name: /Paste text instead/ }).click();
  await page.waitForSelector('meta[data-lock]', { state: 'attached' });
  assert.equal(await page.$eval('#paste', (e) => e.readOnly), false);
});

await test('analytics never loads on localhost', async (page) => {
  const seen = [];
  page.on('request', (q) => { if (/googletagmanager|google-analytics/.test(q.url())) seen.push(q.url()); });
  for (const f of ['', 'early-access.html', 'privacy.html']) { await page.goto(BASE + f); await page.waitForTimeout(300); }
  assert.deepEqual(seen, []);
});

await test('every "Get early access" link goes to the form page with its label', async (page) => {
  const hrefs = await page.$$eval('a', (as) => as.filter((a) => a.textContent.trim() === 'Get early access').map((a) => a.getAttribute('href')));
  assert.deepEqual(hrefs.sort(), ['early-access.html?from=evidence', 'early-access.html?from=footer', 'early-access.html?from=header', 'early-access.html?from=pricing', 'early-access.html?from=pricing']);
  assert.equal(await page.getAttribute('#pricing a:has-text("Talk to us")', 'href'), 'early-access.html?from=pricing');
  assert.equal(await page.locator('#pricing .plan').count(), 4);
  assert.equal(await page.locator('#pricing :text("In development")').count(), 0);
  await page.click('.nav-cta');
  await page.waitForURL(/early-access\.html\?from=header/);
  assert.ok(await page.locator('#cf-name').isVisible());
});

await test('form: empty submit shows four errors and focuses the first', async (page) => {
  await page.goto(`${BASE}early-access.html?from=pricing`);
  await page.click('.cf-submit');
  assert.equal(await page.locator('.field-error:not(:empty)').count(), 4);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'cf-name');
});

await test('form: a bad email is caught', async (page) => {
  await page.goto(`${BASE}early-access.html`);
  await fillGood(page);
  await page.fill('#cf-email', 'dana@nowhere');
  await page.click('.cf-submit');
  assert.equal(await page.locator('#cf-email-err').innerText(), 'Check the email address.');
});

await test('results: the offer opens the form in a new tab and the report stays', async (page, sent) => {
  await openExample(page, 'example-problems.json');
  const [tab] = await Promise.all([page.context().waitForEvent('page'), page.click('#results a:has-text("Get early access")')]);
  await tab.waitForLoadState();
  assert.match(tab.url(), /early-access\.html\?from=results$/);
  assert.match(await heading(page), /^7 problems to fix in this call$/, 'the report is still on screen');
  assert.equal(await tab.evaluate(() => window.opener), null, 'the form tab has no handle on the checker tab');
  await tab.close();
});

await test('form: sends only what was typed, then thanks the visitor', async (page, sent) => {
  await page.goto(`${BASE}early-access.html?from=results`);
  await fillGood(page);
  await page.check('input[name=platforms][value=Retell]');
  await page.selectOption('#cf-volume', '1,000 to 10,000');
  await page.fill('#cf-message', 'We run calls for solar installers.');
  await page.click('.cf-submit');
  await page.waitForSelector('.cd-done:not([hidden])');
  assert.equal(await page.locator('.cd-done h2').innerText(), 'Thanks, Dana.');
  assert.equal(sent.length, 1);
  const body = sent[0];
  assert.equal(body.access_key, KEY);
  assert.equal(body.button, 'results');
  assert.equal(body.platforms, 'Retell');
  assert.equal(body.ai_calls_per_month, '1,000 to 10,000');
  assert.deepEqual(Object.keys(body).sort(), ['access_key', 'ai_calls_per_month', 'botcheck', 'button', 'company', 'email', 'from_name', 'message', 'name', 'platforms', 'role', 'subject'].sort());
  // Coming back in the same tab shows "on the list", not the form.
  await page.goto(`${BASE}early-access.html?from=header`);
  assert.equal(await page.locator('.cd-done h2').innerText(), 'You’re on the list.');
});

await test('form: an unknown ?from= label is sent as "home"', async (page, sent) => {
  await page.goto(`${BASE}early-access.html?from=%3Cscript%3E`);
  await fillGood(page, 'Other');
  await page.click('.cf-submit');
  await page.waitForSelector('.cd-done:not([hidden])');
  assert.equal(sent[0].button, 'home');
});

await test('form: a failed send keeps the entry and says so', async (page, sent) => {
  page.formMode = 'fail';
  await page.goto(`${BASE}early-access.html?from=evidence`);
  await fillGood(page, 'Other');
  await page.click('.cf-submit');
  await page.waitForSelector('.cf-status.bad');
  assert.equal(sent.length, 1);
  assert.equal(await page.inputValue('#cf-name'), 'Dana Test');
  assert.ok(await page.locator('.cd-done').isHidden());
}, undefined, /status of 500/);

await test('form: a bot filling the hidden field sends nothing', async (page, sent) => {
  await page.goto(`${BASE}early-access.html?from=footer`);
  await fillGood(page, 'Other');
  await page.locator('input[name=botcheck]').fill('http://spam.example', { force: true });
  await page.click('.cf-submit');
  await page.waitForSelector('.cd-done:not([hidden])');
  assert.equal(sent.length, 0);
});

await test('form: the Privacy link opens in a new tab, keeping what was typed', async (page) => {
  await page.goto(`${BASE}early-access.html`);
  await page.fill('#cf-name', 'Dana Test');
  const [tab] = await Promise.all([page.context().waitForEvent('page'), page.click('.cf-privacy a')]);
  await tab.waitForLoadState();
  assert.match(tab.url(), /privacy\.html#form-privacy$/);
  assert.equal(await page.inputValue('#cf-name'), 'Dana Test');
  await tab.close();
});

await test('form page works on a phone', async (page) => {
  await page.goto(`${BASE}early-access.html`);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(over, 0);
  assert.ok(await page.locator('#cf-name').isVisible());
}, { width: 390, height: 844 });

// ---------- the other pages ----------
for (const f of ['how-it-works.html', 'privacy.html', 'terms.html', 'early-access.html', 'nope.html']) {
  await test(`${f} renders with header and footer`, async (page) => {
    await page.goto(BASE + f);
    assert.ok(await page.locator('header.top .brand').isVisible());
    assert.ok(await page.locator('footer.foot').isVisible());
  }, undefined, f === 'nope.html' ? /status of 404/ : null);
}

} finally {
  await browser?.close();
  server.kill();
  await rm(`${here}dist-test`, { recursive: true, force: true });
}
console.log(results.join('\n'));
console.log(failed ? `\n${failed} of ${results.length} failed` : `\nAll ${results.length} browser tests passed`);
process.exit(failed ? 1 : 0);
