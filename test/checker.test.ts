import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkBusinessNamed, checkCallbackNumber, checkHonestAnswer, checkStopInstructions, findPhoneNumber, type Turn } from '@cr/core';
import { buildFixes } from '../checker/src/fixes.ts';
import { loadInput, parseText } from '../checker/src/load.ts';
import { checkCalls, DEFAULT_OPTIONS, type CallReport, type CheckId, type Result } from '../checker/src/run.ts';
import { pdfText } from '../checker/src/pdf.ts';
import { verdict } from '../checker/src/words.ts';

const sample = (f: string) => readFileSync(new URL(`../checker/public/samples/${f}`, import.meta.url), 'utf8');
const results = (r: CallReport): Partial<Record<CheckId, Result>> => Object.fromEntries(r.rows.map((x) => [x.id, x.result]));
const agent = (text: string, start_s = 1): Turn => ({ role: 'agent', start_s, end_s: start_s + 3, text });
const cust = (text: string, start_s = 5): Turn => ({ role: 'customer', start_s, end_s: start_s + 2, text });

/** Same shape and flow as our first real Retell web call (25 Dec 2026), retyped with no ids, links or tokens. */
const RETELL_WEB_CALL = JSON.stringify({
  call_id: 'call_test', call_type: 'web_call', agent_name: 'test', start_timestamp: 1798199572428, end_timestamp: 1798199604830,
  transcript_object: (
    [
      ['agent', 'Hi, this is Emily from Oakhaven Solar. You asked for a solar quote online yesterday. Do you have a quick minute?', 0.17, 6.5],
      ['user', 'Yeah. Sure. ', 7, 7.9],
      ['agent', 'Great. Do you own your home?', 8.6, 10.2],
      ['user', 'Are you a robot? ', 18, 19],
      ['agent', "Yes, I'm an AI assistant. ", 19.8, 21.4],
      ['user', 'Please take me off your list. ', 22.2, 23.8],
      ['agent', 'Before you go, we ', 24.6, 25.8],
      ['user', 'I ', 26, 26.1],
      ['agent', 'actually have a ', 26.1, 26.7],
      ['user', 'said take off your list. ', 26.8, 28],
      ['agent', "Okay, I've added your number to our do not call list. Goodbye.", 28.7, 32.1],
    ] as [string, string, number, number][]
  ).map(([role, content, start, end]) => ({ role, content, words: [{ word: content, start, end }] })),
});

describe('free checker: a real Retell web call (no phone numbers, people talking over each other)', () => {
  const r = checkCalls(loadInput(RETELL_WEB_CALL).calls, DEFAULT_OPTIONS)[0]!;
  const get = (id: CheckId) => r.rows.find((x) => x.id === id)!;

  it('says the AI statement came only when asked', () => {
    expect(get('ai_disclosure')).toMatchObject({ result: 'warn' });
    expect(get('ai_disclosure').detail).toContain('only after the person asked');
  });
  it('confirming a removal is not telling the person how to stop', () => {
    expect(get('stop_instructions').result).toBe('fail');
  });
  it('makes no claim about an area code when the file has no number', () => {
    expect(get('recording_notice').detail).not.toContain('area code');
    expect(get('calling_hours').result).toBe('not_checked');
  });
  it('finds the selling after the request and shows quotes in time order', () => {
    const s = get('stop_honoured');
    expect(s.result).toBe('fail');
    expect(s.quotes.map((x) => x.at_s)).toEqual([...s.quotes.map((x) => x.at_s)].sort((a, b) => a - b));
  });
  it('hears a stop request when speech-to-text drops a word', () => {
    const turns = [agent('Hi, this is Emily from Oakhaven Solar.'), cust('said take off your list.'), agent('We have a discount.', 9)];
    expect(checkStopInstructions([...turns, agent('You can say stop.', 12)], true).result).toBe('fail');
  });
});

describe('free checker: loading files', () => {
  it('reads a Retell call export', () => {
    const r = loadInput(sample('example-problems.json'));
    expect(r.calls).toHaveLength(1);
    const c = r.calls[0]!;
    expect(c.source).toBe('retell');
    expect(c.to).toBe('+16175550142');
    expect(c.startedAt).toBe('2026-12-22T01:20:00.000Z');
    expect(c.turns[1]).toMatchObject({ role: 'agent', start_s: 1.5 });
    expect(c.timing).toBe('file');
  });

  it('reads a Vapi call, a Vapi webhook and a list of calls', () => {
    const call = JSON.parse(sample('example-clean.json'));
    expect(loadInput(JSON.stringify(call)).calls[0]).toMatchObject({ source: 'vapi', to: '+15035550142' });
    const hook = { message: { type: 'end-of-call-report', call: { id: call.id, customer: call.customer }, artifact: call.artifact, startedAt: call.startedAt, endedAt: call.endedAt } };
    expect(loadInput(JSON.stringify(hook)).calls[0]!.turns).toHaveLength(8);
    expect(loadInput(JSON.stringify([call, call])).calls).toHaveLength(2);
    expect(loadInput(JSON.stringify({ data: [call] })).calls).toHaveLength(1);
  });

  it('reads plain text with timestamps, and estimates times without them', () => {
    const timed = parseText('[00:01] Agent: Hi, this is Sam, an AI assistant from Acme Roofing.\n[00:09] Customer: Hi.');
    expect('turns' in timed && timed.timing).toBe('file');
    expect('turns' in timed && timed.turns[1]!.start_s).toBe(9);
    const plain = parseText('AI: Hello there, this is an AI assistant.\nUser: Who is this?\nwrapped line');
    expect('turns' in plain && plain.timing).toBe('estimated');
    expect('turns' in plain && plain.turns[1]!.text).toBe('Who is this? wrapped line');
  });

  it('asks which speaker is the AI when names are used, then uses the answer', () => {
    const text = 'Emily: Hi, this is Emily, an AI assistant from Oakhaven Solar.\nJohn: Hello.\nEmily: Great.';
    expect(loadInput(text).speakers).toEqual(['Emily', 'John']);
    const r = loadInput(text, { agentLabel: 'Emily' });
    expect(r.calls[0]!.turns.map((t) => t.role)).toEqual(['agent', 'customer', 'agent']);
  });

  it('reads a GoHighLevel-style JSON with a text transcript', () => {
    const ghl = { id: 'ghl1', locationId: 'loc', contactId: 'c1', phone: '+14155550142', dateAdded: '2026-12-22T18:00:00Z', transcript: 'Agent: Hi, this is an AI assistant from Acme.\nContact: Hi.' };
    const c = loadInput(JSON.stringify(ghl)).calls[0]!;
    expect(c).toMatchObject({ source: 'ghl', to: '+14155550142', startedAt: '2026-12-22T18:00:00.000Z' });
    expect(c.turns.map((t) => t.role)).toEqual(['agent', 'customer']);
  });

  it('explains what is wrong with files it cannot read', () => {
    expect(loadInput('').error).toMatch(/empty/);
    expect(loadInput('just one line of prose').error).toMatch(/who said what/);
    expect(loadInput('{"foo": 1}').error).toMatch(/transcript/);
  });
});

describe('free checker: the checks', () => {
  it('finds every problem in the example call', () => {
    const [r] = checkCalls(loadInput(sample('example-problems.json')).calls, DEFAULT_OPTIONS);
    expect(results(r!)).toEqual({
      ai_disclosure: 'fail', business_named: 'pass', recording_notice: 'fail', stop_instructions: 'fail', stop_honoured: 'fail',
      honest_answer: 'fail', callback_number: 'fail', calling_hours: 'fail', consent: 'not_checked',
    });
    expect(r!.state).toBe('MA');
    expect(r!.rows.find((x) => x.id === 'recording_notice')!.detail).toMatch(/is in MA, where everyone on the call must agree/);
    expect(r!.rows.find((x) => x.id === 'calling_hours')!.detail).toMatch(/after the allowed end time/);
    expect(verdict([r!]).headline).toBe('7 problems to fix in this call');
  });

  it('passes the clean example', () => {
    const [r] = checkCalls(loadInput(sample('example-clean.json')).calls, DEFAULT_OPTIONS);
    expect(r!.fails + r!.warns).toBe(0);
    expect(results(r!)).toMatchObject({ honest_answer: 'pass', callback_number: 'pass', calling_hours: 'pass', stop_honoured: 'not_needed' });
    expect(r!.business).toBe('Maple & Pine Dental');
    expect(verdict([r!])).toMatchObject({ tone: 'good', headline: 'No problems found in this call' });
    expect(verdict([r!]).sub).toMatch(/Not checked: permission to call/);
  });

  it('merges problems into fixes by where they are fixed, with the platform’s own words', () => {
    const reports = checkCalls(loadInput(sample('example-problems.json')).calls, DEFAULT_OPTIONS);
    const fixes = buildFixes(reports, 'retell', { recorded: true, sales: true });
    expect(fixes.map((f) => f.where)).toEqual(['opening', 'prompt', 'schedule']);
    expect(fixes[0]!.how).toMatch(/In Retell/);
    expect(fixes[0]!.paste).toBe('Hi, this is [agent name], an AI assistant calling on a recorded line from Oakhaven Solar. If you’d rather not get these calls, just say stop.');
    expect(fixes[1]!.checks.map((c) => c.id)).toEqual(['stop_honoured', 'honest_answer', 'callback_number']);
  });

  it('uses the details the user adds: call type, time, consent', () => {
    const calls = loadInput('Agent: Hi, this is Sam, an AI assistant on a recorded line from Acme Roofing.\nCustomer: Hi.').calls;
    expect(results(checkCalls(calls, DEFAULT_OPTIONS)[0]!).calling_hours).toBe('not_checked');
    const sunday = checkCalls(calls, { ...DEFAULT_OPTIONS, to: '(215) 555-0142', startedAt: '2026-12-20T17:00:00Z' })[0]!; // Sunday noon in Philadelphia
    expect(results(sunday).calling_hours).toBe('fail');
    const service = checkCalls(calls, { ...DEFAULT_OPTIONS, callType: 'service' })[0]!;
    expect(results(service)).toMatchObject({ calling_hours: 'not_needed', stop_instructions: 'not_needed' });
    const stated = checkCalls(calls, { ...DEFAULT_OPTIONS, consentSource: 'web form acme.example/quote', consentDate: '2026-12-01', startedAt: '2026-12-20T17:00:00Z' })[0]!;
    expect(stated.rows.find((x) => x.id === 'consent')).toMatchObject({ result: 'stated' });
    const late = checkCalls(calls, { ...DEFAULT_OPTIONS, consentSource: 'web form', consentDate: '2026-12-21', startedAt: '2026-12-20T17:00:00Z' })[0]!;
    expect(results(late).consent).toBe('fail');
  });

  it('flags a later call to a number that said stop, in a file of several calls', () => {
    const call = JSON.parse(sample('example-problems.json'));
    const later = { ...call, call_id: 'call_2', start_timestamp: call.start_timestamp + 2 * 86_400_000, end_timestamp: call.end_timestamp + 2 * 86_400_000 };
    const reports = checkCalls(loadInput(JSON.stringify([later, call])).calls, DEFAULT_OPTIONS);
    expect(results(reports[0]!).called_after_stop).toBe('fail'); // file order kept, time order used
    expect(results(reports[1]!).called_after_stop).toBe('pass');
    expect(verdict(reports).headline).toBe('2 of 2 calls have problems to fix');
  });

  it('is deterministic: the same file gives the same report', () => {
    const a = checkCalls(loadInput(sample('example-problems.json')).calls, DEFAULT_OPTIONS);
    const b = checkCalls(loadInput(sample('example-problems.json')).calls, DEFAULT_OPTIONS);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe('identification checks (core)', () => {
  it('business named at the start, later, or not at all', () => {
    expect(checkBusinessNamed([agent('Hi, this is Sam calling from Acme Roofing. Got a minute?')])).toMatchObject({ result: 'pass', value: 'Acme Roofing' });
    expect(checkBusinessNamed([agent('Hi, am I speaking with John?'), cust('Yes'), agent('Great.', 8), agent('I work with Bright Homes.', 40)])).toMatchObject({ result: 'warn', value: 'Bright Homes' });
    expect(checkBusinessNamed([agent('Hi, am I speaking with John?')]).result).toBe('fail');
    expect(checkBusinessNamed([agent('Hi, this is Sam from the team.')], 'Acme Roofing LLC').result).toBe('fail');
  });

  it('callback number in digits or spoken', () => {
    expect(findPhoneNumber('Call us at (503) 555-0199 any time.')?.number).toBe('(503) 555-0199');
    expect(findPhoneNumber('Our number is six one seven, five five five, oh one nine nine.')?.number).toBe('6175550199');
    expect(findPhoneNumber('Our number is six one seven double five five oh one nine nine.')?.number).toBe('6175550199');
    expect(findPhoneNumber('We open at 9 and close at 5.')).toBeNull();
    expect(checkCallbackNumber([agent('Thanks, bye.')]).result).toBe('fail');
  });

  it('honest answer when asked “are you a robot?”', () => {
    const ask = cust('Am I talking to a real person?', 4);
    expect(checkHonestAnswer([agent('Hi'), ask, agent("Yes, I'm a real person.", 6)]).result).toBe('fail');
    expect(checkHonestAnswer([agent('Hi'), ask, agent("No, I'm an AI assistant, not a real person.", 6)]).result).toBe('pass');
    expect(checkHonestAnswer([agent('Hi'), ask, agent('Great question! Anyway, about your roof.', 6)]).result).toBe('warn');
    expect(checkHonestAnswer([agent('Hi'), cust('Sure.')]).result).toBe('not_needed');
  });

  it('stop instructions are needed on sales calls only', () => {
    expect(checkStopInstructions([agent('Hi, if you’d rather not get these calls, just say stop.')], true).result).toBe('pass');
    expect(checkStopInstructions([agent('Hi there.')], true).result).toBe('fail');
    expect(checkStopInstructions([agent('Hi there.')], false).result).toBe('not_needed');
  });
});

describe('PDF text', () => {
  it('keeps Latin-1 letters and replaces what standard fonts cannot draw', () => {
    expect(pdfText('José said “stop” – now… ✓')).toBe('José said "stop" - now... ?');
  });
});

describe('free checker: hostile input (security review, 24 Dec 2026)', () => {
  it('words inherited from Object do not count as digits', () => {
    expect(findPhoneNumber('We are a general constructor here.')).toBeNull();
    expect(findPhoneNumber('double constructor toString valueOf')).toBeNull();
    expect(checkCallbackNumber([agent('An AI from the local constructor company.')]).result).toBe('fail');
  });

  it('long lines, many lines and huge timestamps stay fast and safe', () => {
    let t = Date.now();
    expect(parseText(`00:00${' '.repeat(40_000)}x\nAgent: hi`)).toBeTruthy();
    const many = Array.from({ length: 40_000 }, (_, i) => `[${Math.floor(i / 3600)}:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}] ${i % 2 ? 'Customer' : 'Agent'}: hello there`).join('\n');
    const r = parseText(many);
    expect('turns' in r && r.turns.length).toBe(40_000);
    expect(Date.now() - t).toBeLessThan(3000);
    expect(loadInput(JSON.stringify({ call_id: 'x', start_timestamp: 1e20, transcript: 'Agent: hi\nUser: hello' })).calls[0]!.startedAt).toBeNull();
  });

  it('the agreed stop line counts as confirming the stop request', () => {
    const turns: Turn[] = [agent('Hi, this is an AI assistant from Acme.', 0), cust('Stop calling me.', 4), agent('Of course. I’ll put your number on our do-not-call list.', 7)];
    const [r] = checkCalls([{ source: 'text', callId: null, from: null, to: null, startedAt: null, endedAt: null, turns, recorded: null, timing: 'file' }], DEFAULT_OPTIONS);
    expect(results(r!).stop_honoured).toBe('pass');
  });
});

describe('free checker: legal logic added 25 Dec 2026', () => {
  const call = (turns: Turn[], extra: Partial<{ to: string; from: string; startedAt: string }> = {}) =>
    ({ source: 'text' as const, callId: null, from: extra.from ?? null, to: extra.to ?? null, startedAt: extra.startedAt ?? null, endedAt: null, turns, recorded: null, timing: 'file' as const });

  it('a one-word "Stop." is a stop request', () => {
    const [r] = checkCalls([call([agent('Hi, this is an AI assistant from Acme.', 0), cust('Stop.', 4), agent('Okay, goodbye.', 6)])], DEFAULT_OPTIONS);
    expect(results(r!).stop_honoured).toBe('fail');
    expect(r!.rows.find((x) => x.id === 'stop_honoured')!.quotes[0]!.text).toBe('Stop.');
  });

  it('a sentence that merely contains "stop" is not a one-word stop request', () => {
    const [r] = checkCalls([call([agent('Hi, this is an AI assistant from Acme.', 0), cust('Is this the bus stop place?', 4)])], DEFAULT_OPTIONS);
    expect(results(r!).stop_honoured).toBe('not_needed');
  });

  it('selling after a stop request fails, even with a confirmation', () => {
    const turns = [agent('Hi, this is an AI assistant from Acme.', 0), cust('Please stop calling me.', 4), agent('Of course. Before you go, we have a special offer this month.', 7)];
    const [r] = checkCalls([call(turns)], DEFAULT_OPTIONS);
    const row = r!.rows.find((x) => x.id === 'stop_honoured')!;
    expect(row.result).toBe('fail');
    expect(row.detail).toContain('kept selling');
  });

  it('a caller number in an all-party state makes the recording notice required', () => {
    const turns = [agent('Hi, this is Sam, an AI assistant from Acme.', 0)];
    const [r] = checkCalls([call(turns, { to: '+15035550142', from: '+14155550100' })], DEFAULT_OPTIONS); // Oregon called, California caller
    const row = r!.rows.find((x) => x.id === 'recording_notice')!;
    expect(row.result).toBe('fail');
    expect(row.detail).toContain('CA');
    expect(row.detail).toContain('your calling number');
  });

  it('the insurance example: kept selling, called after stop, late call and the Florida daily limit', () => {
    const reps = checkCalls(loadInput(sample('example-insurance-day.json')).calls, DEFAULT_OPTIONS);
    expect(reps).toHaveLength(6);
    expect(results(reps[0]!).stop_honoured).toBe('fail');
    expect(results(reps[3]!).called_after_stop).toBe('fail');
    const late = reps[5]!.rows.find((x) => x.id === 'calling_hours')!;
    expect(late.result).toBe('fail');
    expect(late.detail).toContain('8 PM');
    expect(late.detail).toContain('FL allows 3');
    expect(results(reps[1]!)).not.toContain('fail');
    expect(verdict(reps).headline).toBe('3 of 6 calls have problems to fix');
  });

  it('the roofing example (GoHighLevel) passes', () => {
    const reps = checkCalls(loadInput(sample('example-roofing-ghl.json')).calls, DEFAULT_OPTIONS);
    expect(reps[0]!.call.source).toBe('ghl');
    expect(reps[0]!.fails + reps[0]!.warns).toBe(0);
  });

  it('every example makes a one-page PDF', async () => {
    const { makePdf, pageCount } = await import('../checker/src/pdf.ts');
    for (const f of ['example-problems.json', 'example-insurance-day.json', 'example-clean.json', 'example-roofing-ghl.json']) {
      const calls = loadInput(sample(f)).calls;
      const reports = checkCalls(calls, DEFAULT_OPTIONS);
      const fixes = buildFixes(reports, calls[0]!.source, { recorded: true, sales: true });
      const bytes = await makePdf({ fileName: f, sha256: 'a'.repeat(64), bytes: 1, checkedAt: '2026-12-25T10:00:00.000Z', reports, fixes, options: DEFAULT_OPTIONS });
      expect(await pageCount(bytes), f).toBe(1);
    }
  });

  it('clampLines never returns more lines than asked and marks cut text', async () => {
    const { clampLines, helvetica } = await import('../checker/src/pdf.ts');
    const font = await helvetica();
    const out = clampLines('word '.repeat(500) + 'x'.repeat(5000), font, 8, 200, 2);
    expect(out).toHaveLength(2);
    expect(out[1]!.endsWith('...')).toBe(true);
    expect(clampLines('short', font, 8, 200, 2)).toEqual(['short']);
  });
});

describe('stop-request rules: false positives from the security review (25 Dec 2026)', () => {
  const call = (turns: Turn[]) => ({ source: 'text' as const, callId: null, from: null, to: null, startedAt: null, endedAt: null, turns, recorded: null, timing: 'file' as const });
  const opts = { ...DEFAULT_OPTIONS, callType: 'service' as const };
  const stop = (turns: Turn[]) => results(checkCalls([call(turns)], opts)[0]!).stop_honoured;

  it('"Cancel." or "End." on a reminder call is not a stop request', () => {
    for (const w of ['Cancel.', 'Cancel it.', 'Please cancel', 'End.', 'Quit it']) {
      expect(stop([agent('Hi, this is an AI assistant from Acme Dental about your cleaning on Friday.', 0), cust(w, 5), agent('I have cancelled the appointment.', 7)]), w).toBe('not_needed');
    }
  });

  it('confirming the removal is not "kept selling"', () => {
    const turns = [agent('Hi, this is an AI assistant from Acme.', 0), cust('Take me off your list.', 4), agent('Can I just confirm the number so we remove the right one?', 7), cust('Yes.', 10), agent('Done, you have been removed.', 12)];
    expect(stop(turns)).toBe('pass');
  });

  it('"Are you sure?" before removing is not selling', () => {
    const turns = [agent('Hi, this is an AI assistant from Acme.', 0), cust('Stop calling me.', 4), agent('Are you sure? Okay, I have removed you.', 7)];
    expect(stop(turns)).toBe('pass');
  });

  it('a file with too many turns is refused, not checked', () => {
    const lines = Array.from({ length: 6_000 }, (_, i) => `${i % 2 ? 'Customer' : 'Agent'}: hi`).join('\n');
    expect(loadInput(lines).error).toMatch(/more than 5,000 lines/);
  });
});
