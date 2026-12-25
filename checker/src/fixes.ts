/**
 * From failed checks to fixes. Problems that are fixed in the same place are merged into one fix, so the user sees
 * "change your opening line" once, not four separate problems. Wording follows design/legal/claims-guide.md.
 */
import type { Source } from './load.ts';
import type { CallReport, CheckId } from './run.ts';

export type FixWhere = 'opening' | 'prompt' | 'schedule' | 'dnc' | 'consent';

export interface Fix {
  where: FixWhere;
  title: string;
  how: string;
  paste: string | null;
  checks: { id: CheckId; calls: number; why: string }[];
}

export const WHY: Record<CheckId, string> = {
  ai_disclosure: 'Maine requires an AI to make clear it isn’t human when a person could think it is, and California requires it on AI-voice robocalls. Saying it first covers both.',
  business_named: 'Federal rules for artificial-voice calls, which include AI voices, require naming the business at the start.',
  recording_notice: 'Some states, like California and Florida, require everyone’s consent to record a call.',
  stop_instructions: 'Federal rules require sales calls with an artificial voice to offer an automated way to opt out, such as saying “stop”, right after naming the business.',
  stop_honoured: 'A stop request must be honoured and the number added to your do-not-call list. Ending the call at once is the safest way to show you did.',
  honest_answer: 'Utah requires an honest answer when someone clearly asks, and Maine bans leading people to think they’re talking to a human.',
  callback_number: 'Federal rules for artificial-voice calls require a phone number people can call, including to ask not to be called.',
  calling_hours: 'Federal law allows 8 AM to 9 PM, but many states are stricter: Florida, Massachusetts and Washington stop at 8 PM, Pennsylvania at 7 PM.',
  called_after_stop: 'A stop request must be processed within a reasonable time, at most 10 business days, and kept for 5 years. Calling again after a stop request can lead to a claim.',
  consent: 'FCC rules require the person’s prior written permission before AI sales calls. A 2026 federal appeals court ruling (Bradford v. Sovereign Pest Control, 5th Cir.) accepts spoken permission in Texas, Louisiana and Mississippi, but written permission is the safe choice everywhere.',
};

const WHERE: Record<'opening' | 'prompt', Record<Source | 'other', string>> = {
  opening: {
    vapi: 'In Vapi, open your assistant and replace its First Message with:',
    retell: 'In Retell, open your agent and replace its welcome message (the first thing it says) with:',
    ghl: 'In GoHighLevel, open your Voice AI agent and replace its greeting with:',
    json: 'In your calling platform, replace the agent’s first message (its greeting) with:',
    text: 'In your calling platform, replace the agent’s first message (its greeting) with:',
    other: 'In your calling platform, replace the agent’s first message (its greeting) with:',
  },
  prompt: {
    vapi: 'In Vapi, open your assistant and add this to its System Prompt:',
    retell: 'In Retell, open your agent and add this to its prompt:',
    ghl: 'In GoHighLevel, open your Voice AI agent and add this to its instructions:',
    json: 'Add this to your agent’s instructions (its system prompt):',
    text: 'Add this to your agent’s instructions (its system prompt):',
    other: 'Add this to your agent’s instructions (its system prompt):',
  },
};

const OPENING_IDS: CheckId[] = ['ai_disclosure', 'business_named', 'recording_notice', 'stop_instructions'];
const PROMPT_IDS: CheckId[] = ['stop_honoured', 'honest_answer', 'callback_number'];

export const PROMPT_LINES: Partial<Record<CheckId, string>> = {
  stop_honoured: 'If the person says stop, remove me, don’t call me, or not interested: say “Of course. I’ll put your number on our do-not-call list.” Then end the call. Never try to change their mind.',
  honest_answer: 'If anyone asks whether you are an AI, a robot or a real person, say clearly that you are an AI assistant, and offer to have a person call back. Never say you are a person.',
  callback_number: 'Before the call ends, always say: “You can reach us at [your business phone number].” Use a number that takes do-not-call requests during business hours.',
};

export function openingLine(business: string | null, o: { recorded: boolean; sales: boolean }): string {
  const biz = business ?? '[your business name]';
  const rec = o.recorded ? 'calling on a recorded line ' : 'calling ';
  const stop = o.sales ? ' If you’d rather not get these calls, just say stop.' : '';
  return `Hi, this is [agent name], an AI assistant ${rec}from ${biz}.${stop}`;
}

/** `recorded` and `sales` come from the options the checks ran with. */
export function buildFixes(reports: CallReport[], source: Source | null, o: { recorded: boolean; sales: boolean }): Fix[] {
  const count = new Map<CheckId, number>();
  for (const r of reports) for (const row of r.rows) if (row.result === 'fail' || row.result === 'warn') count.set(row.id, (count.get(row.id) ?? 0) + 1);
  const checks = (ids: CheckId[]) => ids.filter((id) => count.has(id)).map((id) => ({ id, calls: count.get(id)!, why: WHY[id] }));
  const src = source ?? 'other';
  const business = reports.map((r) => r.business).find(Boolean) ?? null;
  const fixes: Fix[] = [];

  const opening = checks(OPENING_IDS);
  if (opening.length) {
    fixes.push({ where: 'opening', title: 'Change your agent’s opening line', how: WHERE.opening[src], paste: openingLine(business, o), checks: opening });
  }
  const prompt = checks(PROMPT_IDS);
  if (prompt.length) {
    fixes.push({ where: 'prompt', title: 'Add rules to your agent’s instructions', how: WHERE.prompt[src], paste: prompt.map((c) => PROMPT_LINES[c.id]!).join('\n\n'), checks: prompt });
  }
  const hours = checks(['calling_hours']);
  if (hours.length) {
    fixes.push({
      where: 'schedule', title: 'Change when your campaign calls', how: 'In your campaign or dialer settings:',
      paste: 'Call only 10 AM to 5 PM in the person’s own time zone, Monday to Saturday, no holidays, and at most 3 calls per person in 24 hours.',
      checks: hours,
    });
  }
  const dnc = checks(['called_after_stop']);
  if (dnc.length) {
    fixes.push({
      where: 'dnc', title: 'Stop calling people who said stop', how: 'In your calling platform or CRM:',
      paste: 'Add these numbers to your do-not-call list now. Then make sure every stop request is added to that list automatically, the same day.',
      checks: dnc,
    });
  }
  const consent = checks(['consent']);
  if (consent.length) {
    fixes.push({ where: 'consent', title: 'Only call people after they agree', how: 'In your lead flow:', paste: 'Don’t start AI calls to a lead until you have their written permission, and keep a record of where and when they gave it.', checks: consent });
  }
  return fixes;
}
