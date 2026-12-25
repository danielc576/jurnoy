export const SPEC = 'callreceipts/v1';
export const DISCLAIMER = 'Automated checks that quote the call transcript. Not legal advice or a legal conclusion.';

export type CheckResult = 'pass' | 'fail' | 'missing' | 'uncertain';
export type Provenance = 'platform_api_confirmed' | 'platform_webhook' | 'customer_upload';
export type Method = 'rule' | 'llm';

export interface Finding {
  at_s: number;
  quote: string;
  method: Method;
}

export interface ConsentCheck {
  result: CheckResult;
  consent_sha256?: string;
  captured_at?: string;
  source_url?: string | null;
  certificate_id?: string | null;
  received_at?: string;
  source?: 'api' | 'csv';
  flags?: string[];
  note?: string;
}

export interface DisclosurePart {
  result: CheckResult;
  finding?: Finding;
  note?: string;
}

export interface DisclosureCheck {
  result: CheckResult;
  ai: DisclosurePart;
  recording: DisclosurePart;
  /** best-practice notes: 'ai_not_in_first_turn', 'question_before_ai_disclosure' */
  flags?: string[];
  /** why a recording notice was required: 'client_setting' or an all-party-consent state such as 'state:FL' */
  recording_required_by?: string | null;
}

export interface OptOutCheck {
  result: CheckResult;
  requested: Finding | null;
  acknowledged?: Finding | null;
  ended_within_s?: number | null;
  pitch_after?: Finding | null;
  called_after_opt_out?: { previous_receipt_id: string; opted_out_at: string } | null;
  note?: string;
}

export interface HoursCheck {
  result: CheckResult;
  local_times?: { time_zone: string; local_time: string }[];
  basis: 'area_code';
  /** US state from the area code; null when unknown */
  state?: string | null;
  allowed_window?: string;
  reason?: 'ok' | 'too_early' | 'too_late' | 'sunday' | 'holiday' | 'too_many_calls';
  rule?: string;
  frequency?: { calls_24h: number; max: number; cite: string } | null;
  rules_version?: string;
  note?: string;
}

export interface Checks {
  consent: ConsentCheck;
  disclosure: DisclosureCheck;
  opt_out: OptOutCheck;
  hours: HoursCheck;
}

export interface ReceiptBody {
  spec: typeof SPEC;
  receipt_id: string;
  environment: 'local' | 'dev' | 'prod';
  client: { id: string; name: string; domain: string | null; domain_verified: boolean };
  call: {
    platform: string;
    platform_call_id: string;
    from: string | null;
    to: string;
    started_at: string;
    ended_at: string;
    duration_s: number;
    provenance: Provenance;
    webhook_matched_platform: boolean | null;
    raw_sha256: string;
    /** the platform API response we re-fetched (D6); null when only the webhook was available */
    api_sha256: string | null;
    transcript_sha256: string;
    audio: {
      sha256: string | null;
      bytes: number | null;
      content_type: string | null;
      host: string | null;
      source_verified: boolean;
      stored_in_vault: boolean;
      fetched_at: string | null;
      note?: string;
    };
  };
  checks: Checks;
  summary: { passed: number; failed: number; missing: number; uncertain: number };
  engine: { checks_version: string; llm_model: string | null; prompt_sha256: string | null; llm_status: 'ok' | 'not_configured' | 'error' };
  disclaimer: string;
}

export function summarize(checks: Checks): ReceiptBody['summary'] {
  const s = { passed: 0, failed: 0, missing: 0, uncertain: 0 };
  for (const c of [checks.consent, checks.disclosure, checks.opt_out, checks.hours]) {
    if (c.result === 'pass') s.passed++;
    else if (c.result === 'fail') s.failed++;
    else if (c.result === 'missing') s.missing++;
    else s.uncertain++;
  }
  return s;
}
