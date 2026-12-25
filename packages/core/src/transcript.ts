import { canonicalSha256 } from './bytes.ts';

export type Role = 'agent' | 'customer';

export interface Turn {
  role: Role;
  start_s: number;
  end_s: number;
  text: string;
}

export interface CanonicalTranscript {
  platform: string;
  platform_call_id: string;
  turns: Turn[];
}

export const round2 = (n: number): number => Math.round(n * 100) / 100;

/** The exact object whose canonical hash is `transcript_sha256` (receipt-spec §3). */
export function canonicalTranscript(platform: string, platformCallId: string, turns: Turn[]): CanonicalTranscript {
  return {
    platform,
    platform_call_id: platformCallId,
    turns: turns.map((t) => ({ role: t.role, start_s: round2(t.start_s), end_s: round2(t.end_s), text: t.text })),
  };
}

export const transcriptSha256 = (t: CanonicalTranscript): string => canonicalSha256(t);
