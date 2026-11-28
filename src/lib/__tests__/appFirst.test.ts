import { beforeEach, describe, expect, it } from 'vitest';
import {
  APP_FIRST_REPEAT_MS,
  appFirstPanelDue,
  isYoungAccount,
  openAppUrlFor,
  playStoreUrlFor,
  readAppFirstDismissedAt,
  recordAppFirstDismissed,
} from '../appFirst';
import { PLAY_STORE_URL } from '../storeLinks';

describe('Play Store link with the install referrer', () => {
  it('POSITIVE: carries the invite code, URL-encoded, as the referrer', () => {
    const url = playStoreUrlFor('ABC12345');
    expect(url).toBe(`${PLAY_STORE_URL}&referrer=invite_code%3DABC12345`);
    const parsed = new URL(url);
    expect(parsed.searchParams.get('id')).toBe('com.circlecare.circlecare');
    expect(parsed.searchParams.get('referrer')).toBe('invite_code=ABC12345');
  });

  it('POSITIVE: a lowercase or padded code is normalised; the legacy 6-character code works', () => {
    expect(playStoreUrlFor(' abc123 ')).toBe(`${PLAY_STORE_URL}&referrer=invite_code%3DABC123`);
  });

  it('NEGATIVE: the referrer holds the invite code and NOTHING else (no extra params, no name, no id)', () => {
    const referrer = new URL(playStoreUrlFor('ABC12345')).searchParams.get('referrer');
    expect(referrer).toBe('invite_code=ABC12345');
    expect([...new URLSearchParams(referrer ?? '').keys()]).toEqual(['invite_code']);
  });

  it('NEGATIVE: anything that is not a complete invite code adds no referrer at all', () => {
    for (const bad of ['', 'ABC', 'ABC1234', 'ABC123456', 'AB-C123', 'ABC123&utm=x', '<script>', undefined, null]) {
      expect(playStoreUrlFor(bad as string | null | undefined), String(bad)).toBe(PLAY_STORE_URL);
    }
  });

  it('POSITIVE: "Open the app" uses the app scheme and the code; no code opens the app only', () => {
    expect(openAppUrlFor('abc12345')).toBe('circlecare://invite/ABC12345');
    expect(openAppUrlFor('nope')).toBe('circlecare://');
  });
});

describe('the weekly dismissal rule', () => {
  beforeEach(() => window.localStorage.clear());

  it('POSITIVE: due when never dismissed, and again a week after a dismissal', () => {
    const t0 = 1_000_000_000_000;
    expect(appFirstPanelDue(null, t0)).toBe(true);
    expect(appFirstPanelDue(t0, t0 + APP_FIRST_REPEAT_MS)).toBe(true);
  });

  it('NEGATIVE: never within a week of a dismissal, even if the clock is set back', () => {
    const t0 = 1_000_000_000_000;
    expect(appFirstPanelDue(t0, t0 + 1)).toBe(false);
    expect(appFirstPanelDue(t0, t0 + APP_FIRST_REPEAT_MS - 1)).toBe(false);
    expect(appFirstPanelDue(t0, t0 - 5_000)).toBe(false);
  });

  it('is stored per person', () => {
    recordAppFirstDismissed('u1', 123);
    expect(readAppFirstDismissedAt('u1')).toBe(123);
    expect(readAppFirstDismissedAt('u2')).toBeNull();
  });
});

describe('young account rule (desktop QR card)', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  it('POSITIVE: under 14 days is young; NEGATIVE: older, missing, junk or future dates are not', () => {
    expect(isYoungAccount('2026-11-25T00:00:00Z', now)).toBe(true);
    expect(isYoungAccount('2026-10-01T00:00:00Z', now)).toBe(false);
    expect(isYoungAccount(undefined, now)).toBe(false);
    expect(isYoungAccount('not a date', now)).toBe(false);
    expect(isYoungAccount('2027-01-01T00:00:00Z', now)).toBe(false);
  });
});
