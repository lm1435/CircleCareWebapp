import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

/**
 * IDENTIFY BY OPAQUE ID ONLY — no email, no person traits, on web as on mobile.
 *
 * `lib/posthog.ts` used to call `posthog.identify(userId, { email })`, and the
 * `email` was threaded through from `authStore.signIn` / `bootstrap` and
 * `recordAnalyticsConsentDecision`. Mobile deliberately does not: its
 * `Analytics.identifyUser(userId)` takes NO traits bag, and documents why —
 * "Removing the parameter removes the door" (services/analytics.ts:2204-2224).
 * The founder's decision is that web matches. `userId` is already a UUID, which
 * is all a join key has to be.
 *
 * THESE TESTS ASSERT THE ABSENCE OF SOMETHING, which is the easy kind to write
 * so that it passes for the wrong reason. So they:
 *   - call through a deliberately loose reference with an email as a second
 *     argument, so a re-added traits bag is actually EXERCISED rather than
 *     merely unreachable through the type;
 *   - assert the exact argument LIST, so `identify(id, {})` — a traits bag that
 *     happens to be empty today and one keystroke from not being — fails too;
 *   - scan every argument of every identify call for the address, so a trait
 *     under a different key name (`$email`, `user_email`, …) fails as well.
 */

const init = vi.fn();
const register = vi.fn();
const capture = vi.fn();
const identify = vi.fn();
const reset = vi.fn();
const optIn = vi.fn();
const optOut = vi.fn();
const captureExceptionSpy = vi.fn();

vi.mock('posthog-js', () => ({
  default: {
    init,
    register,
    capture,
    identify,
    reset,
    opt_in_capturing: optIn,
    opt_out_capturing: optOut,
    captureException: captureExceptionSpy,
  },
}));

const EMAIL = 'pat@example.com';

async function loadFresh() {
  vi.resetModules();
  vi.doMock('@/lib/env', () => ({
    env: {
      VITE_SUPABASE_URL: 'https://test.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'anon',
      VITE_API_URL: 'http://localhost:3000',
      VITE_POSTHOG_KEY: 'phc_test_key',
    },
  }));
  const posthogModule = await import('posthog-js');
  const loader = await import('@/lib/posthogLoader');
  loader.__primePosthogForTests(posthogModule.default);

  const posthog = await import('@/lib/posthog');
  return { ...posthog };
}

/**
 * Every argument of every `posthog.identify` call, flattened to a string. If an
 * address is anywhere in there — under any key, at any depth — this finds it.
 */
function everythingSentToIdentify(): string {
  return JSON.stringify(identify.mock.calls);
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.doUnmock('@/lib/env');
});

describe('identifyUser never identifies (no usage-data consent since 1.4.6)', () => {
  it('N: posthog.identify is never called, even with a legacy "agreed" value stored', async () => {
    localStorage.setItem('cc_analytics_enabled', 'true');
    const { initAnalytics, identifyUser } = await loadFresh();
    initAnalytics();

    identifyUser('user-42');

    expect(identify).not.toHaveBeenCalled();
  });

  it('N: an email handed in by a caller goes nowhere', async () => {
    const { initAnalytics, identifyUser } = await loadFresh();
    initAnalytics();

    const loose = identifyUser as unknown as (id: string, email?: string) => void;
    loose('user-42', EMAIL);

    expect(identify).not.toHaveBeenCalled();
    expect(everythingSentToIdentify()).not.toContain(EMAIL);
  });

  it('takes exactly one parameter — the door is removed, not merely unused', async () => {
    const { identifyUser } = await loadFresh();
    expect(identifyUser.length).toBe(1);
  });
});
