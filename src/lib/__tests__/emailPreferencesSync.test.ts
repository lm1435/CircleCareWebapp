import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '@/lib/api';
import { Analytics } from '@/lib/analytics';
import {
  EMAIL_PREFS_RETRY_DELAYS_MS,
  clearEmailPreferences,
  consumeEmailPreferencesIntent,
  flushEmailPreferences,
  hasQueuedEmailPreferences,
  queueEmailPreferencesForSignup,
  setEmailPreferencesIntent,
} from '@/lib/emailPreferencesSync';

const put = vi.mocked(apiClient.put);
const OK = { data: { signup_region: 'europe', marketing_consent: true } };
let setSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  put.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  clearEmailPreferences();
  setSpy = vi.spyOn(Analytics, 'marketingConsentSet').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('flushEmailPreferences', () => {
  it('P: sends the queued Europe answer once, then clears it, then reports the event', async () => {
    put.mockResolvedValue(OK as never);
    queueEmailPreferencesForSignup('u1', { region: 'europe', consent: true, path: 'email' });
    await flushEmailPreferences('u1');
    expect(put).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledWith('/users/me/email-preferences', { signup_region: 'europe', marketing_consent: true });
    expect(hasQueuedEmailPreferences('u1')).toBe(false);
    expect(setSpy).toHaveBeenCalledWith('europe', true, 'email');
    await flushEmailPreferences('u1');
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('P: a non-European account sends region "other" with consent false', async () => {
    put.mockResolvedValue(OK as never);
    queueEmailPreferencesForSignup('u2', { region: 'other', consent: false, path: 'google' });
    await flushEmailPreferences('u2');
    expect(put).toHaveBeenCalledWith('/users/me/email-preferences', { signup_region: 'other', marketing_consent: false });
    expect(setSpy).toHaveBeenCalledWith('other', false, 'google');
  });

  it('N: a sign-in to an account with nothing queued sends nothing', async () => {
    await flushEmailPreferences('existing-user');
    expect(put).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();
  });

  it('N: an answer queued for account A is never sent under account B', async () => {
    queueEmailPreferencesForSignup('A', { region: 'europe', consent: true, path: 'email' });
    await flushEmailPreferences('B');
    expect(put).not.toHaveBeenCalled();
    expect(hasQueuedEmailPreferences('A')).toBe(true);
  });

  it('P: a failed save does not throw, shows nothing, is retried with backoff, and lands', async () => {
    put.mockRejectedValueOnce({ code: 'ERR_NETWORK' }).mockResolvedValue(OK as never);
    queueEmailPreferencesForSignup('u1', { region: 'europe', consent: true, path: 'invited' });
    await expect(flushEmailPreferences('u1')).resolves.toBeUndefined();
    expect(hasQueuedEmailPreferences('u1')).toBe(true);
    expect(setSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(EMAIL_PREFS_RETRY_DELAYS_MS[0] + 10);
    expect(put).toHaveBeenCalledTimes(2);
    expect(hasQueuedEmailPreferences('u1')).toBe(false);
    expect(setSpy).toHaveBeenCalledWith('europe', true, 'invited');
  });

  it('P: a 429 and a 5xx are retried', async () => {
    put
      .mockRejectedValueOnce({ response: { status: 429, data: { error: { code: 'RATE_LIMIT' } } } })
      .mockRejectedValueOnce({ response: { status: 500, data: { error: { code: 'SERVER_ERROR' } } } })
      .mockResolvedValue(OK as never);
    queueEmailPreferencesForSignup('u1', { region: 'europe', consent: false, path: 'email' });
    await flushEmailPreferences('u1');
    await vi.advanceTimersByTimeAsync(EMAIL_PREFS_RETRY_DELAYS_MS[0] + 10);
    await vi.advanceTimersByTimeAsync(EMAIL_PREFS_RETRY_DELAYS_MS[1] + 10);
    expect(put).toHaveBeenCalledTimes(3);
    expect(hasQueuedEmailPreferences('u1')).toBe(false);
  });

  it('N: a 400 or 401 is dropped, never looped', async () => {
    put.mockRejectedValue({ response: { status: 400, data: { error: { code: 'VALIDATION_ERROR' } } } });
    queueEmailPreferencesForSignup('u1', { region: 'europe', consent: true, path: 'email' });
    await flushEmailPreferences('u1');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(put).toHaveBeenCalledTimes(1);
    expect(hasQueuedEmailPreferences('u1')).toBe(false);
    put.mockReset();
    put.mockRejectedValue({ response: { status: 401, data: { error: { code: 'UNAUTHORIZED' } } } });
    queueEmailPreferencesForSignup('u1', { region: 'europe', consent: true, path: 'email' });
    await flushEmailPreferences('u1');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('P: survives a reload: a fresh flush for the same account sends what is still queued', async () => {
    put.mockRejectedValueOnce({ code: 'ERR_NETWORK' }).mockResolvedValue(OK as never);
    queueEmailPreferencesForSignup('u1', { region: 'europe', consent: true, path: 'email' });
    await flushEmailPreferences('u1');
    expect(JSON.parse(localStorage.getItem('cc_email_prefs_pending') as string).u1.consent).toBe(true);
    await flushEmailPreferences('u1');
    expect(put).toHaveBeenCalledTimes(2);
  });

  it('N: sign-out clears the queue and a sleeping retry never sends (not for another account either)', async () => {
    put.mockRejectedValue({ code: 'ERR_NETWORK' });
    queueEmailPreferencesForSignup('u1', { region: 'europe', consent: true, path: 'email' });
    await flushEmailPreferences('u1');
    clearEmailPreferences();
    expect(localStorage.getItem('cc_email_prefs_pending')).toBeNull();
    put.mockReset();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await flushEmailPreferences('u1');
    await flushEmailPreferences('u2');
    expect(put).not.toHaveBeenCalled();
  });

  it('N: stores no email, name or free text, only the enum and booleans', () => {
    queueEmailPreferencesForSignup('u1', { region: 'europe', consent: true, path: 'email' });
    const raw = localStorage.getItem('cc_email_prefs_pending') as string;
    expect(Object.keys(JSON.parse(raw).u1).sort()).toEqual(['at', 'attempts', 'consent', 'path', 'region']);
  });
});

describe('the OAuth intent', () => {
  it('P: is read once and cleared', () => {
    setEmailPreferencesIntent({ region: 'europe', consent: true, path: 'apple' });
    expect(consumeEmailPreferencesIntent()).toEqual({ region: 'europe', consent: true, path: 'apple' });
    expect(consumeEmailPreferencesIntent()).toBeNull();
  });
  it('N: garbage in storage is ignored', () => {
    sessionStorage.setItem('cc_email_prefs_intent', '{"region":"mars"}');
    expect(consumeEmailPreferencesIntent()).toBeNull();
  });
  it('N: clearEmailPreferences (sign-out) drops a parked intent', () => {
    setEmailPreferencesIntent({ region: 'europe', consent: true, path: 'google' });
    clearEmailPreferences();
    expect(consumeEmailPreferencesIntent()).toBeNull();
  });
});
