import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAnalyticsConsent, __resetAnalyticsConsentCache } from '../analyticsConsent';

// Tips events (docs/plans/tips.md "Analytics") and the `tips_enabled` boolean the coordinator asked for on the
// funnel events that measure the effect of tips. Same names and props as mobile. Enums, counts and booleans ONLY.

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
vi.mock('@/api/tips', () => ({ patchTips: vi.fn().mockResolvedValue({ tips_enabled: true, tips_seen: {}, tips_row_until: null }), TIPS_PATH: '/x' }));

async function load() {
  vi.resetModules();
  vi.doMock('@/lib/env', () => ({
    env: {
      VITE_SUPABASE_URL: 'https://test.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'anon',
      VITE_API_URL: 'http://localhost:3000',
      VITE_POSTHOG_KEY: 'phc_test',
    },
  }));
  const posthogModule = await import('posthog-js');
  const loader = await import('@/lib/posthogLoader');
  loader.__primePosthogForTests(posthogModule.default);
  const { Analytics } = await import('@/lib/analytics');
  const store = await import('@/tips/tipsStore');
  return { A: Analytics, store };
}

beforeEach(() => {
  capture.mockClear();
  window.localStorage.clear();
  __resetAnalyticsConsentCache();
  setAnalyticsConsent(true);
});
afterEach(() => {
  vi.doUnmock('@/lib/env');
});

const lastProps = (event: string) => capture.mock.calls.filter((c) => c[0] === event).at(-1)?.[1];

describe('tips events', () => {
  it('POSITIVE: the four events fire with exactly their documented properties', async () => {
    const { A } = await load();
    A.tipGuideStarted({ guide: 'today' });
    A.tipShown({ guide: 'today', index: 2 });
    A.tipShown({ guide: 'form_task', index: 3, remindersState: 'n_a' });
    A.tipGuideFinished({ guide: 'menu_bar', outcome: 'acted', lastIndex: 2, tipCount: 5 });
    A.tipsToggled({ enabled: false, surface: 'settings' });
    expect(capture.mock.calls).toEqual([
      ['tip_guide_started', { guide: 'today' }],
      ['tip_shown', { guide: 'today', index: 2 }],
      ['tip_shown', { guide: 'form_task', index: 3, reminders_state: 'n_a' }],
      ['tip_guide_finished', { guide: 'menu_bar', outcome: 'acted', last_index: 2, tip_count: 5 }],
      ['tips_toggled', { enabled: false, surface: 'settings' }],
    ]);
  });

  it('NEGATIVE: a stray value (free text, an id) can never ride along: closed sets only', async () => {
    const { A } = await load();
    A.tipGuideStarted({ guide: 'Rosa 550e8400-e29b-41d4-a716-446655440001' });
    A.tipShown({ guide: 'today', index: 1, remindersState: 'granted' as never });
    A.tipGuideFinished({ guide: 'today', outcome: 'bogus' as never, lastIndex: 9999, tipCount: Number.NaN });
    expect(JSON.stringify(capture.mock.calls)).not.toMatch(/Rosa|550e8400/);
    expect(lastProps('tip_shown')).toEqual({ guide: 'today', index: 1, reminders_state: 'n_a' });
    expect(lastProps('tip_guide_finished')).toEqual({ guide: 'today', outcome: 'done', last_index: 10, tip_count: 0 });
  });

  it('NEGATIVE: reminders_state is absent on every tip but the Reminders tip', async () => {
    const { A } = await load();
    A.tipShown({ guide: 'form_medication', index: 1 });
    expect(lastProps('tip_shown')).not.toHaveProperty('reminders_state');
  });
});

describe('tips_enabled on the funnel events', () => {
  const fire = (A: Awaited<ReturnType<typeof load>>['A']) => {
    A.entryFormOpened({ type: 'medication', entry: 'next_step' });
    A.medicationFormAbandoned({ lastField: 'none', hasName: false, hasSchedule: false, entry: 'form', entrySource: 'next_step', secondsOpen: 3 });
    A.appointmentFormAbandoned({ lastField: 'title' as never, entrySource: 'next_step', secondsOpen: 3 });
    A.todayViewed({ has_items: true, next_up_count: 1, coaching: 'none' });
  };
  const EVENTS = ['entry_form_opened', 'medication_form_abandoned', 'appointment_form_abandoned', 'today_viewed'];

  it('POSITIVE: true when the account has tips on', async () => {
    const { A, store } = await load();
    store.adoptUser('u1', { tips_enabled: true, tips_seen: {}, tips_row_until: null });
    fire(A);
    for (const e of EVENTS) expect(lastProps(e), e).toMatchObject({ tips_enabled: true });
  });

  it('POSITIVE: false when the account has tips off', async () => {
    const { A, store } = await load();
    store.adoptUser('u1', { tips_enabled: false, tips_seen: {}, tips_row_until: null });
    fire(A);
    for (const e of EVENTS) expect(lastProps(e), e).toMatchObject({ tips_enabled: false });
  });

  it('NEGATIVE: false (never absent, never true) when the backend does not support tips', async () => {
    const { A, store } = await load();
    store.adoptUser('u1', {});
    fire(A);
    for (const e of EVENTS) expect(lastProps(e), e).toMatchObject({ tips_enabled: false });
  });

  it('NEGATIVE: other events do not carry the flag, and the existing properties are untouched', async () => {
    const { A, store } = await load();
    store.adoptUser('u1', { tips_enabled: true, tips_seen: {}, tips_row_until: null });
    A.todayAllItemsOpened();
    expect(lastProps('today_all_items_opened')).toEqual({});
    A.entryFormOpened({ type: 'task', entry: 'add_menu' as never });
    expect(lastProps('entry_form_opened')).toEqual({ type: 'task', entry: 'add_menu', tips_enabled: true });
  });
});

describe('navigation events (nav_selected, nav_reselected, back_to_circles_tapped)', () => {
  it('POSITIVE: exact names and properties; method is always tap on web', async () => {
    const { A } = await load();
    A.navSelected({ level: 'care_tab', to: 'tasks', from: 'meds' });
    A.navReselected({ level: 'bottom_bar', to: 'care' });
    A.backToCirclesTapped({ fromLevelTab: 'today', circleCount: 1 });
    A.backToCirclesTapped({ fromLevelTab: 'health', circleCount: 2 });
    A.backToCirclesTapped({ fromLevelTab: 'care', circleCount: 7 });
    expect(capture.mock.calls).toEqual([
      ['nav_selected', { level: 'care_tab', to: 'tasks', from: 'meds', method: 'tap' }],
      ['nav_reselected', { level: 'bottom_bar', to: 'care' }],
      ['back_to_circles_tapped', { from_level_tab: 'today', circle_count_bucket: '1' }],
      ['back_to_circles_tapped', { from_level_tab: 'health', circle_count_bucket: '2' }],
      ['back_to_circles_tapped', { from_level_tab: 'care', circle_count_bucket: '3_plus' }],
    ]);
  });

  it('NEGATIVE: a path, a name or an id can never ride along (closed enums per level)', async () => {
    const { A } = await load();
    A.navSelected({ level: 'care_tab', to: '/circles/550e8400/meds', from: 'Rosa' });
    A.navSelected({ level: 'calendar_range', to: 'decade', from: 'week' });
    expect(capture.mock.calls[0][1]).toEqual({ level: 'care_tab', to: 'other', from: 'other', method: 'tap' });
    expect(capture.mock.calls[1][1]).toMatchObject({ to: 'day', from: 'week' });
    expect(JSON.stringify(capture.mock.calls)).not.toMatch(/550e8400|Rosa|circles/);
  });
});

describe('app first events', () => {
  it('POSITIVE: names and enums; the invite code can never ride along', async () => {
    const { A } = await load();
    A.appFirstShown({ surface: 'invite', platform: 'android' });
    A.appFirstStoreTapped({ surface: 'invite', store: 'play' });
    A.appFirstOpenAppTapped({ surface: 'invite' });
    A.appFirstContinueWebTapped({ surface: 'invite' });
    A.appFirstCodeCopied();
    A.appFirstDismissed({ surface: 'post_join' });
    A.appFirstShown({ surface: 'ABC12345' as never, platform: 'ABC12345' as never });
    expect(capture.mock.calls.slice(0, 6)).toEqual([
      ['app_first_shown', { surface: 'invite', platform: 'android' }],
      ['app_first_store_tapped', { surface: 'invite', store: 'play' }],
      ['app_first_open_app_tapped', { surface: 'invite' }],
      ['app_first_continue_web_tapped', { surface: 'invite' }],
      ['app_first_code_copied', {}],
      ['app_first_dismissed', { surface: 'post_join' }],
    ]);
    expect(JSON.stringify(capture.mock.calls)).not.toContain('ABC12345');
  });
});
