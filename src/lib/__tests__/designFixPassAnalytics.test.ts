import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAnalyticsConsent, __resetAnalyticsConsentCache } from '../analyticsConsent';

// Design fix pass 1.4.4 (docs/plans/design-fix-pass-1-4-4.md): the empty Pending invitations page's
// "Enter an invite code" button reports `pending_invites_enter_code_tapped`, named identically to
// mobile. No properties at all: no circle_id, no other id, no counts, no text.

const capture = vi.fn();
vi.mock('posthog-js', () => ({
  default: {
    init: vi.fn(),
    register: vi.fn(),
    capture,
    identify: vi.fn(),
    reset: vi.fn(),
    opt_out_capturing: vi.fn(),
    opt_in_capturing: vi.fn(),
    captureException: vi.fn(),
  },
}));

async function load(key: string | null = 'phc_test') {
  vi.resetModules();
  vi.doMock('@/lib/env', () => ({
    env: {
      VITE_SUPABASE_URL: 'https://test.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'anon',
      VITE_API_URL: 'http://localhost:3000',
      VITE_POSTHOG_KEY: key ?? undefined,
    },
  }));
  const posthogModule = await import('posthog-js');
  const loader = await import('@/lib/posthogLoader');
  loader.__primePosthogForTests(posthogModule.default);
  const mod = await import('../analytics');
  return mod.Analytics;
}

beforeEach(() => {
  capture.mockReset();
  localStorage.clear();
  __resetAnalyticsConsentCache();
  setAnalyticsConsent(true);
});
afterEach(() => vi.resetModules());

describe('design fix pass analytics', () => {
  it('P: pending_invites_enter_code_tapped fires with no properties', async () => {
    const A = await load();
    A.pendingInvitesEnterCodeTapped();
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith('pending_invites_enter_code_tapped', {});
  });

  it('N: the event carries no circle_id and no id of any kind', async () => {
    const A = await load();
    A.pendingInvitesEnterCodeTapped();
    const props = capture.mock.calls[0]![1] as Record<string, unknown>;
    expect(Object.keys(props)).toEqual([]);
    expect(JSON.stringify(props)).not.toMatch(/circle_id|_id/);
  });

  it('N: nothing is captured when analytics is not configured', async () => {
    const A = await load(null);
    A.pendingInvitesEnterCodeTapped();
    expect(capture).not.toHaveBeenCalled();
  });
});
