import { describe, expect, it } from 'vitest';
import { analyticsAllowed, cleanEvent } from '../checker/src/analytics.ts';

describe('analytics event filter (D21)', () => {
  it('passes known events, labels and whole-number counts', () => {
    expect(cleanEvent({ event: 'check_done', calls: 1, problems: 7 })).toEqual({ event: 'check_done', calls: 1, problems: 7 });
    expect(cleanEvent({ event: 'contact_open', from: 'pricing' })).toEqual({ event: 'contact_open', from: 'pricing' });
  });
  it('drops unknown events, keys, free text, phone-like strings and odd numbers', () => {
    expect(cleanEvent({ event: 'anything' })).toBeNull();
    expect(cleanEvent({ event: 'example_open', file: 'my-call-5551234567.txt', quote: 'take me off your list' })).toEqual({ event: 'example_open' });
    expect(cleanEvent({ event: 'check_done', calls: 5551234567, problems: 1.5 })).toEqual({ event: 'check_done' });
    expect(cleanEvent({ event: 'contact_open', from: '5551234567' })).toEqual({ event: 'contact_open' });
  });
  it('never loads without a container ID (tests and local builds)', () => {
    expect(analyticsAllowed({ protocol: 'https:', hostname: 'jurnoy.com' }, 'America/New_York', undefined)).toBe(false);
  });
});
