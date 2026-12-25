import { describe, expect, it } from 'vitest';
import { LIMITS, clean, leadPayload, validateLead, type Lead } from '../checker/src/lead.ts';

const good: Lead = {
  name: '  Dana Test ',
  email: 'dana@example.com',
  company: 'Test Agency',
  role: 'AI-calling agency',
  platforms: ['Retell', 'Vapi'],
  volume: '1,000 to 10,000',
  message: 'We run calls for solar installers.',
  botcheck: '',
};

describe('early-access form', () => {
  it('accepts a complete entry', () => {
    expect(validateLead(good)).toEqual({});
  });

  it('requires name, email, company and role', () => {
    expect(Object.keys(validateLead({ ...good, name: ' ', email: '', company: '', role: '' })).sort()).toEqual(['company', 'email', 'name', 'role']);
  });

  it('rejects malformed emails and unknown roles', () => {
    for (const email of ['dana', 'dana@', 'dana@nowhere', 'da na@example.com', '@example.com']) expect(validateLead({ ...good, email }).email).toBe('Check the email address.');
    expect(validateLead({ ...good, role: 'Hacker' }).role).toBe('Choose one.');
  });

  it('sends only known fields, trimmed and capped', () => {
    const p = leadPayload({ ...good, platforms: ['Retell', '<script>'], volume: 'lots', message: 'x'.repeat(5000) }, 'pricing', 'key-123456');
    expect(Object.keys(p).sort()).toEqual(['access_key', 'ai_calls_per_month', 'botcheck', 'button', 'company', 'email', 'from_name', 'message', 'name', 'platforms', 'role', 'subject']);
    expect(p.name).toBe('Dana Test');
    expect(p.platforms).toBe('Retell');
    expect(p.ai_calls_per_month).toBe('Not given');
    expect(p.message).toHaveLength(LIMITS.message);
    expect(p.subject).toBe('Early access request: Test Agency');
    expect(p.button).toBe('pricing');
    expect(p.botcheck).toBe('');
  });

  it('strips control characters', () => {
    expect(clean('Da\u0000na\u0007 ', 50)).toBe('Dana');
  });
});

describe('early-access form: single-line fields', () => {
  it('removes line breaks from fields that go into the email subject', () => {
    const p = leadPayload({ ...good, company: 'Evil\r\nBcc: x@example.com', message: 'line one\nline two' }, 'home', 'key-123456');
    expect(p.company).toBe('Evil Bcc: x@example.com');
    expect(p.subject).not.toMatch(/[\r\n]/);
    expect(p.message).toBe('line one\nline two');
  });
});
