import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * End-to-end tests of the REAL lazy-load + anonymous-client interaction across
 * lib/posthog.ts, lib/pageview.ts and lib/posthogLoader.ts, WITHOUT the
 * `__primePosthogForTests` seam (priming would hide lazy-load bugs).
 *
 * 1.4.6: no usage-data consent. Every visitor gets the ANONYMOUS client: it is
 * built at boot, never opted in, never identified, and a legacy "agreed" value
 * left by an older build changes nothing.
 */

const capture = vi.fn();
const init = vi.fn();
const register = vi.fn();
const optIn = vi.fn();
const optOut = vi.fn();
const resetFn = vi.fn();
const identifyFn = vi.fn();

// No factory-call spy: vitest caches the mock factory's result across
// `vi.resetModules()`, so "the factory ran" only held for whichever test ran
// FIRST and failed under `--sequence.shuffle`. Tests assert on the fresh
// loader's own state instead — something each test itself causes.
vi.mock('posthog-js', () => ({
  default: {
    init,
    register,
    capture,
    reset: resetFn,
    opt_in_capturing: optIn,
    opt_out_capturing: optOut,
    identify: identifyFn,
    captureException: vi.fn(),
  },
}));

/** Import the real posthog.ts + pageview.ts + posthogLoader.ts, all fresh, with a PostHog key configured. */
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
  const posthog = await import('@/lib/posthog');
  const pageview = await import('@/lib/pageview');
  const loader = await import('@/lib/posthogLoader');
  return { ...posthog, ...pageview, ...loader };
}

/** Flush pending microtasks — enough ticks for a dynamic import() plus its
 *  chained `.then(configure)` to fully settle. A macrotask boundary always
 *  runs after every microtask queued before it. Used as a belt-and-suspenders
 *  on top of directly awaiting `loadPosthogModule()` below. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  capture.mockClear();
  init.mockClear();
  register.mockClear();
  optIn.mockClear();
  optOut.mockClear();
  resetFn.mockClear();
  identifyFn.mockClear();
  localStorage.clear();
});

afterEach(() => {
  vi.doUnmock('@/lib/env');
});

describe('every visitor gets an ANONYMOUS client at boot', () => {
  it.each([
    ['nothing stored', null],
    ['a legacy "agreed" value stored by an older build', 'true'],
  ])('%s: init, never opts in, never identifies; logout resets without opting out', async (_label, legacy) => {
    if (legacy !== null) localStorage.setItem('cc_analytics_enabled', legacy);
    const { initAnalytics, resetAnalytics, identifyUser, loadPosthogModule, getLoadedPosthogModule } =
      await loadFresh();
    expect(getLoadedPosthogModule()).toBeNull();

    initAnalytics();
    await loadPosthogModule();
    await flush();

    expect(getLoadedPosthogModule()?.init).toBe(init);
    expect(init).toHaveBeenCalledTimes(1);
    expect(optIn).not.toHaveBeenCalled();

    identifyUser('user-1'); // the auth store on sign-in
    expect(identifyFn).not.toHaveBeenCalled();

    resetAnalytics(); // logout
    expect(resetFn).toHaveBeenCalledTimes(1);
    expect(optOut).not.toHaveBeenCalled();
  });

  it('N: session replay stays disabled and ids are stripped by before_send', async () => {
    const { initAnalytics, loadPosthogModule } = await loadFresh();
    initAnalytics();
    await loadPosthogModule();
    await flush();
    const options = init.mock.calls[0][1] as {
      disable_session_recording: boolean;
      persistence: string;
      before_send: (e: unknown) => { properties?: Record<string, unknown> } | null;
    };
    expect(options.disable_session_recording).toBe(true);
    expect(options.persistence).toBe('memory');
    const out = options.before_send({
      event: 'circle_viewed',
      properties: { circle_id: '3f2b1c8e-9d4a-4b6f-8e1a-2c3d4e5f6a7b', role: 'owner' },
    });
    expect(out?.properties?.circle_id).toBeUndefined();
    expect(out?.properties?.role).toBe('owner');
  });
});

describe('trackPageview fired before the SDK loads is delivered once initAnalytics finishes', () => {
  it('delivers the queued $pageview end-to-end', async () => {
    const { initAnalytics, trackPageview, loadPosthogModule } = await loadFresh();

    trackPageview('/login'); // fires before ANY load has started
    expect(capture).not.toHaveBeenCalled();

    initAnalytics();
    await loadPosthogModule();
    await flush();

    expect(capture).toHaveBeenCalledWith(
      '$pageview',
      expect.objectContaining({ $pathname: '/login' })
    );
  });
});
