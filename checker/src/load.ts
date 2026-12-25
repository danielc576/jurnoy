/**
 * Turn whatever the user drops in (a Retell or Vapi call export or webhook, a GoHighLevel or other JSON, or plain
 * transcript text) into calls with turns. Nothing here touches the network.
 */
import type { Turn } from '@cr/core';
import { AGENT_ROLES, CUSTOMER_ROLES, fromCustom, fromRetell, fromVapi, isoFrom, isoFromMs, type LooseCall } from '@cr/platforms/parse';

export type Source = 'retell' | 'vapi' | 'ghl' | 'json' | 'text';

export interface UploadedCall {
  source: Source;
  callId: string | null;
  from: string | null;
  to: string | null;
  startedAt: string | null;
  endedAt: string | null;
  turns: Turn[];
  recorded: boolean | null; // true when the file has a recording link
  timing: 'file' | 'estimated';
}

export interface LoadResult {
  calls: UploadedCall[];
  /** speaker names we could not place: the page asks which one is the AI agent */
  speakers?: string[];
  error?: string;
}

export const SOURCE_NAME: Record<Source, string> = { retell: 'Retell AI', vapi: 'Vapi', ghl: 'GoHighLevel', json: 'JSON file', text: 'Text transcript' };
export const MAX_BYTES = 20 * 1024 * 1024;
export const MAX_CALLS = 500;
/** A real call has a few hundred turns at most; these caps keep hostile files from freezing the tab. */
export const MAX_TURNS = 5_000;
export const MAX_TOTAL_TURNS = 50_000;

function limited(r: LoadResult): LoadResult {
  if (r.error || !r.calls.length) return r;
  if (r.calls.some((c) => c.turns.length > MAX_TURNS)) return { calls: [], error: `A call in this file has more than ${MAX_TURNS.toLocaleString('en-US')} lines of conversation. That isn’t a normal call transcript.` };
  if (r.calls.reduce((n, c) => n + c.turns.length, 0) > MAX_TOTAL_TURNS) return { calls: [], error: `This file has more than ${MAX_TOTAL_TURNS.toLocaleString('en-US')} lines of conversation. Split it into smaller files.` };
  return r;
}
const WORDS_PER_S = 2.5; // about 150 spoken words a minute
const HEAD = 200; // speaker labels and timestamps are matched in the first 200 characters only (linear on huge lines)

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null);

// ---------- plain text ----------

const TS = String.raw`(\d{1,2}):(\d{2})(?::(\d{2}))?(?:[.,]\d+)?`;
const LABEL = String.raw`([A-Za-z][A-Za-z0-9 ._'-]{0,30}?)`;
const LINE_PATTERNS = [
  new RegExp(String.raw`^\s*[\[(]?${TS}[\])]?\s*(?:[-–|]\s*)?${LABEL}\s*[:：]\s*(.*)$`), // [00:03] Agent: Hi
  new RegExp(String.raw`^\s*${LABEL}\s*[\[(]${TS}[\])]\s*[:：]?\s*(.*)$`), // Agent (00:03): Hi
  new RegExp(String.raw`^\s*${LABEL}\s*[:：]\s*(.*)$`), // Agent: Hi
];

const secs = (h: string | undefined, m: string | undefined, s: string | undefined): number =>
  s !== undefined ? Number(h) * 3600 + Number(m) * 60 + Number(s) : Number(h) * 60 + Number(m);

function roleOf(label: string): 'agent' | 'customer' | null {
  const l = label.trim().toLowerCase();
  if (AGENT_ROLES.has(l)) return 'agent';
  if (CUSTOMER_ROLES.has(l)) return 'customer';
  if (/\b(agent|ai|bot|assistant|robot)\b/.test(l)) return 'agent';
  if (/\b(customer|user|lead|contact|caller|callee|prospect|human)\b/.test(l)) return 'customer';
  return null;
}

interface RawLine {
  label: string;
  at: number | null;
  text: string;
}

function splitLines(text: string): RawLine[] {
  const out: RawLine[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let hit: RawLine | null = null;
    for (const [i, re] of LINE_PATTERNS.entries()) {
      const head = line.slice(0, HEAD);
      const tail = line.slice(HEAD);
      const m = re.exec(head);
      if (!m) continue;
      if (i === 0) hit = { at: secs(m[1], m[2], m[3]), label: m[4]!, text: m[5]! + tail };
      else if (i === 1) hit = { label: m[1]!, at: secs(m[2], m[3], m[4]), text: m[5]! + tail };
      else hit = { label: m[1]!, at: null, text: m[2]! + tail };
      if (hit.text.startsWith('//') || hit.label.trim().split(/\s+/).length > 4) hit = null; // a URL or a sentence, not a speaker
      if (hit) break;
    }
    if (hit) out.push({ ...hit, label: hit.label.trim() });
    else if (out.length) out[out.length - 1]!.text += ` ${line.trim()}`; // a wrapped line
  }
  return out.filter((l) => l.text.trim());
}

/** Times from the file, or estimated from word count when there are none. */
function timeTurns(lines: { role: 'agent' | 'customer'; at: number | null; text: string }[]): { turns: Turn[]; timing: UploadedCall['timing'] } {
  const hasTimes = lines.some((l) => l.at !== null);
  // the next line's timestamp, computed in one backward pass
  const nextAts: (number | null)[] = new Array(lines.length).fill(null);
  for (let i = lines.length - 2, next: number | null = null; i >= 0; i--) {
    if (lines[i + 1]!.at !== null) next = lines[i + 1]!.at;
    nextAts[i] = next;
  }
  let clock = 0;
  const turns: Turn[] = lines.map((l, i) => {
    const words = l.text.trim().split(/\s+/).length;
    const dur = Math.max(1, words / WORDS_PER_S);
    let start: number;
    if (hasTimes) start = l.at ?? (i > 0 ? clock : 0);
    else start = clock;
    const nextAt = hasTimes ? nextAts[i]! : null;
    const end = nextAt !== null && nextAt > start ? Math.min(start + dur, nextAt) : start + dur;
    clock = end + (hasTimes ? 0 : 0.5);
    return { role: l.role, start_s: Math.round(start * 100) / 100, end_s: Math.round(end * 100) / 100, text: l.text.trim() };
  });
  return { turns, timing: hasTimes ? 'file' : 'estimated' };
}

export function parseText(text: string, agentLabel?: string): { turns: Turn[]; timing: UploadedCall['timing']; speakers?: string[] } | { error: string } {
  const lines = splitLines(text);
  if (lines.length < 2) return { error: 'We couldn’t tell who said what. Each line should start with the speaker, like “Agent: Hello” or “Customer: Hi”.' };
  const labels = [...new Set(lines.map((l) => l.label))];
  const known = new Map(labels.map((l) => [l, roleOf(l)]));
  const unknown = labels.filter((l) => !known.get(l));
  if (unknown.length) {
    if (agentLabel && labels.includes(agentLabel)) {
      for (const l of labels) known.set(l, l === agentLabel ? 'agent' : 'customer');
    } else if (unknown.length === 1 && labels.length === 2) {
      const other = known.get(labels.find((l) => l !== unknown[0])!);
      known.set(unknown[0]!, other === 'agent' ? 'customer' : 'agent');
    } else {
      return { turns: [], timing: 'estimated', speakers: labels.slice(0, 6) };
    }
  }
  const roles = lines.map((l) => ({ role: known.get(l.label)!, at: l.at, text: l.text }));
  if (!roles.some((r) => r.role === 'agent')) return { error: 'We couldn’t find the AI agent’s lines in this transcript.' };
  return timeTurns(roles);
}

// ---------- JSON ----------

function textTranscript(c: Obj): string | null {
  const art = isObj(c.artifact) ? c.artifact : null;
  return str(c.transcript) ?? str(art?.transcript) ?? str(c.transcription);
}

const PHONE_KEYS = ['to', 'to_number', 'toNumber', 'phone', 'phone_number', 'phoneNumber', 'contact_phone', 'contactPhone', 'customer_number', 'customerNumber', 'callee'];
const TIME_KEYS = ['started_at', 'startedAt', 'start_time', 'startTime', 'start_timestamp', 'call_start', 'callStartTime', 'dateAdded', 'createdAt', 'date', 'timestamp'];
const END_KEYS = ['ended_at', 'endedAt', 'end_time', 'endTime', 'end_timestamp', 'call_end'];

function pick(o: Obj, keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
  return undefined;
}
const anyTime = (v: unknown): string | null => (typeof v === 'number' || /^\d{10,13}$/.test(String(v ?? '')) ? isoFromMs(Math.abs(Number(v)) < 1e12 ? Number(v) * 1000 : Number(v)) : isoFrom(v));

/** GoHighLevel and any other JSON: look for the usual field names. */
function fromGeneric(o: Obj): LooseCall & { ghl: boolean } {
  const contact = isObj(o.contact) ? o.contact : isObj(o.customer) ? o.customer : {};
  const toRaw = pick(o, PHONE_KEYS) ?? pick(contact, ['phone', 'number', 'phoneNumber']);
  const turns: Turn[] = [];
  const arr = [o.transcript, o.messages, o.turns, o.conversation, o.transcription].find(Array.isArray) as Obj[] | undefined;
  if (arr) {
    let clock = 0;
    for (const x of arr) {
      if (!isObj(x)) continue;
      const label = String(x.role ?? x.speaker ?? x.sender ?? x.from ?? '');
      const role = roleOf(label);
      const text = str(x.text) ?? str(x.content) ?? str(x.message) ?? str(x.body) ?? str(x.utterance);
      if (!role || !text) continue;
      const t = [x.start_s, x.start, x.startTime, x.secondsFromStart, x.offset].find((v) => typeof v === 'number') as number | undefined;
      const start = t ?? clock;
      const end = typeof x.end_s === 'number' ? x.end_s : typeof x.end === 'number' ? x.end : start + Math.max(1, text.split(/\s+/).length / WORDS_PER_S);
      clock = end;
      turns.push({ role, start_s: start, end_s: end, text });
    }
  }
  return {
    platform: 'custom',
    callId: str(o.call_id) ?? str(o.callId) ?? str(o.id),
    from: str(o.from) ?? str(o.from_number),
    to: str(toRaw),
    startedAt: anyTime(pick(o, TIME_KEYS)),
    endedAt: anyTime(pick(o, END_KEYS)),
    turns,
    recordingUrl: str(o.recording_url) ?? str(o.recordingUrl),
    ghl: 'locationId' in o || 'contactId' in o || 'location_id' in o || 'contact_id' in o,
  };
}

function oneCall(item: Obj, agentLabel?: string): { call?: UploadedCall; speakers?: string[]; error?: string } {
  let loose: LooseCall;
  let source: Source;
  const msg = isObj(item.message) ? item.message : null;
  if (msg && isObj(msg.call)) {
    loose = fromVapi(msg.call, msg);
    source = 'vapi';
  } else if (typeof item.event === 'string' && isObj(item.call)) {
    loose = fromRetell(item.call);
    source = 'retell';
  } else if ('transcript_object' in item || ('call_id' in item && 'start_timestamp' in item)) {
    loose = fromRetell(item);
    source = 'retell';
  } else if (isObj(item.artifact) || (typeof item.id === 'string' && (isObj(item.customer) || 'assistantId' in item || 'orgId' in item))) {
    loose = fromVapi(item);
    source = 'vapi';
  } else if ('call_id' in item && 'started_at' in item && 'transcript' in item) {
    loose = fromCustom(item);
    source = 'json';
  } else {
    const g = fromGeneric(item);
    loose = g;
    source = g.ghl ? 'ghl' : 'json';
  }
  let timing: UploadedCall['timing'] = 'file';
  let turns = loose.turns;
  if (!turns.length) {
    const t = textTranscript(msg ?? item) ?? (isObj(item.call) ? textTranscript(item.call) : null);
    if (!t) return { error: 'We couldn’t find a transcript in this file.' };
    const p = parseText(t, agentLabel);
    if ('error' in p) return { error: p.error };
    if (p.speakers) return { speakers: p.speakers };
    turns = p.turns;
    timing = p.timing;
  } else if (source === 'json' && loose.platform === 'custom' && turns.every((t, i) => t.start_s === i)) {
    timing = 'estimated';
  }
  return {
    call: {
      source,
      callId: loose.callId,
      from: loose.from,
      to: loose.to,
      startedAt: loose.startedAt,
      endedAt: loose.endedAt,
      turns,
      recorded: loose.recordingUrl ? true : null,
      timing,
    },
  };
}

export function loadInput(text: string, opts: { agentLabel?: string } = {}): LoadResult {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return { calls: [], error: 'The file is empty.' };
  let json: unknown = undefined;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      json = JSON.parse(trimmed);
    } catch {
      json = undefined;
    }
  }
  if (json === undefined) {
    const p = parseText(trimmed, opts.agentLabel);
    if ('error' in p) return { calls: [], error: p.error };
    if (p.speakers) return { calls: [], speakers: p.speakers };
    return limited({ calls: [{ source: 'text', callId: null, from: null, to: null, startedAt: null, endedAt: null, turns: p.turns, recorded: null, timing: p.timing }] });
  }
  let items: unknown[];
  if (Array.isArray(json)) items = json;
  else if (isObj(json)) {
    const list = [json.calls, json.data, json.results, json.items].find(Array.isArray) as unknown[] | undefined;
    items = list ?? [json];
  } else return { calls: [], error: 'This file isn’t a call export we recognise.' };
  if (items.length > MAX_CALLS) return { calls: [], error: `This file has ${items.length} calls. The free checker takes up to ${MAX_CALLS} at a time.` };
  const calls: UploadedCall[] = [];
  let firstError: string | null = null;
  for (const it of items) {
    if (!isObj(it)) continue;
    const r = oneCall(it, opts.agentLabel);
    if (r.speakers) return { calls: [], speakers: r.speakers };
    if (r.call) calls.push(r.call);
    else firstError ??= r.error ?? null;
  }
  if (!calls.length) return { calls: [], error: firstError ?? 'We couldn’t find a call in this file.' };
  return limited({ calls });
}
