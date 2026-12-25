/**
 * Payload → call mapping for Retell, Vapi and the "any platform" JSON, with no Node APIs, so the same code runs on the
 * server (adapters) and in the browser (the free checker, D17). Fields may be missing here; the adapters reject calls
 * without an id or timestamps, the checker reports what it could not check.
 */
import type { Turn } from '@cr/core';

export interface LooseCall {
  platform: 'retell' | 'vapi' | 'custom';
  callId: string | null;
  from: string | null;
  to: string | null;
  startedAt: string | null; // ISO UTC
  endedAt: string | null;
  turns: Turn[];
  recordingUrl: string | null;
}

export function isoFromMs(ms: unknown): string | null {
  const n = typeof ms === 'string' && ms.trim() !== '' ? Number(ms) : ms;
  if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 8.64e15) return null;
  return new Date(n).toISOString();
}

export function isoFrom(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

// ---------- Retell ----------

export function retellTurns(obj: unknown): Turn[] {
  if (!Array.isArray(obj)) return [];
  const turns: Turn[] = [];
  for (const u of obj as Record<string, unknown>[]) {
    const role = u.role === 'agent' ? 'agent' : u.role === 'user' ? 'customer' : null;
    const text = typeof u.content === 'string' ? u.content : '';
    if (!role || !text) continue;
    const words = Array.isArray(u.words) ? (u.words as { start?: number; end?: number }[]) : [];
    const start = typeof words[0]?.start === 'number' ? words[0].start : null;
    const end = typeof words[words.length - 1]?.end === 'number' ? words[words.length - 1]!.end! : null;
    const prev = turns[turns.length - 1];
    turns.push({ role, start_s: start ?? prev?.end_s ?? 0, end_s: end ?? start ?? prev?.end_s ?? 0, text });
  }
  return turns;
}

export function fromRetell(c: Record<string, unknown>): LooseCall {
  return {
    platform: 'retell',
    callId: str(c.call_id),
    from: str(c.from_number),
    to: str(c.to_number),
    startedAt: isoFromMs(c.start_timestamp),
    endedAt: isoFromMs(c.end_timestamp),
    turns: retellTurns(c.transcript_object),
    recordingUrl: str(c.recording_url), // confirm: also recording_multi_channel_url
  };
}

// ---------- Vapi ----------

export function vapiTurns(messages: unknown, callStartMs: number | null): Turn[] {
  if (!Array.isArray(messages)) return [];
  const turns: Turn[] = [];
  for (const m of messages as Record<string, unknown>[]) {
    const role = m.role === 'bot' || m.role === 'assistant' ? 'agent' : m.role === 'user' ? 'customer' : null;
    const text = typeof m.message === 'string' ? m.message : typeof m.content === 'string' ? m.content : '';
    if (!role || !text) continue;
    let start = typeof m.secondsFromStart === 'number' ? m.secondsFromStart : null;
    if (start === null && typeof m.time === 'number' && callStartMs !== null) start = (m.time - callStartMs) / 1000;
    let end: number | null = null;
    if (typeof m.endTime === 'number' && typeof m.time === 'number' && start !== null) end = start + (m.endTime - m.time) / 1000;
    else if (typeof m.duration === 'number' && start !== null) end = start + m.duration / 1000;
    const prev = turns[turns.length - 1];
    const s = start ?? prev?.end_s ?? 0;
    turns.push({ role, start_s: s, end_s: end ?? s, text });
  }
  return turns;
}

function vapiRecording(...sources: (Record<string, unknown> | undefined)[]): string | null {
  for (const s of sources) {
    if (!s) continue;
    const rec = s.recording as Record<string, unknown> | undefined;
    const mono = rec?.mono as Record<string, unknown> | undefined;
    const candidates = [mono?.combinedUrl, rec?.url, rec?.combinedUrl, s.recordingUrl];
    for (const c of candidates) if (typeof c === 'string' && c.startsWith('http')) return c;
  }
  return null;
}

/** `call` is a Vapi call object; `report` the end-of-call-report message when the call came from a webhook. */
export function fromVapi(call: Record<string, unknown>, report?: Record<string, unknown>): LooseCall {
  const artifact = (report?.artifact ?? call.artifact) as Record<string, unknown> | undefined;
  const startedAt = isoFrom(report?.startedAt ?? call.startedAt);
  const customer = call.customer as Record<string, unknown> | undefined;
  const phone = call.phoneNumber as Record<string, unknown> | undefined;
  const messages = artifact?.messages ?? report?.messages ?? call.messages;
  return {
    platform: 'vapi',
    callId: str(call.id),
    from: str(phone?.number),
    to: str(customer?.number),
    startedAt,
    endedAt: isoFrom(report?.endedAt ?? call.endedAt),
    turns: vapiTurns(messages, startedAt ? Date.parse(startedAt) : null),
    recordingUrl: vapiRecording(artifact, report, call),
  };
}

// ---------- Any platform ----------

export const AGENT_ROLES = new Set(['agent', 'assistant', 'bot', 'ai', 'ai agent', 'ai assistant', 'virtual assistant', 'voice ai']);
export const CUSTOMER_ROLES = new Set(['customer', 'user', 'human', 'lead', 'caller', 'callee', 'contact', 'prospect', 'client']);

/** Server format: "Agent: …" / "Customer: …" lines, or an array of { role, text, start_s, end_s }. No timing in text = one "second" per turn. */
export function parseTranscript(t: unknown): Turn[] {
  if (typeof t === 'string') {
    const turns: Turn[] = [];
    for (const line of t.split(/\r?\n/)) {
      const m = /^\s*([A-Za-z ]{2,20}):\s*(.+)$/.exec(line);
      if (!m) continue;
      const who = m[1]!.trim().toLowerCase();
      const role = AGENT_ROLES.has(who) ? 'agent' : CUSTOMER_ROLES.has(who) ? 'customer' : null;
      if (!role) continue;
      const at = turns.length;
      turns.push({ role, start_s: at, end_s: at, text: m[2]!.trim() });
    }
    return turns;
  }
  if (!Array.isArray(t)) return [];
  const turns: Turn[] = [];
  for (const x of t as Record<string, unknown>[]) {
    const r = String(x.role ?? x.speaker ?? '').toLowerCase();
    const role = AGENT_ROLES.has(r) ? 'agent' : CUSTOMER_ROLES.has(r) ? 'customer' : null;
    const text = typeof x.text === 'string' ? x.text : typeof x.content === 'string' ? x.content : '';
    if (!role || !text) continue;
    const prev = turns[turns.length - 1];
    const start = typeof x.start_s === 'number' ? x.start_s : (prev?.end_s ?? 0);
    const end = typeof x.end_s === 'number' ? x.end_s : start;
    turns.push({ role, start_s: start, end_s: end, text });
  }
  return turns;
}

export function fromCustom(j: Record<string, unknown>): LooseCall {
  const url = str(j.recording_url);
  return {
    platform: 'custom',
    callId: typeof j.call_id === 'string' ? j.call_id.slice(0, 200) : null,
    from: str(j.from),
    to: str(j.to),
    startedAt: isoFrom(j.started_at),
    endedAt: isoFrom(j.ended_at),
    turns: parseTranscript(j.transcript),
    recordingUrl: url && url.startsWith('http') ? url : null,
  };
}
