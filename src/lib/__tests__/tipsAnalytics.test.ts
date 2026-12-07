import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Tips events (docs/plans/tips-whole-picture.md "Analytics") and the `tips_enabled` boolean the coordinator asked for on the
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
});
afterEach(() => {
  vi.doUnmock('@/lib/env');
});

const lastProps = (event: string) => capture.mock.calls.filter((c) => c[0] === event).at(-1)?.[1];

describe('tips events', () => {
  it('POSITIVE: the tips events fire with exactly their documented properties', async () => {
    const { A } = await load();
    A.tipGuideStarted({ guide: 'today' });
    A.tipShown({ guide: 'today', index: 2 });
    A.tipGuideFinished({ guide: 'today', outcome: 'skipped', lastIndex: 2, tipCount: 5 });
    A.tipsToggled({ enabled: false, surface: 'settings' });
    expect(capture.mock.calls).toEqual([
      ['tip_guide_started', { guide: 'today', replay: false }],
      ['tip_shown', { guide: 'today', index: 2 }],
      ['tip_guide_finished', { guide: 'today', outcome: 'skipped', last_index: 2, tip_count: 5 }],
      ['tips_toggled', { enabled: false, surface: 'settings' }],
    ]);
  });

  it('NEGATIVE: a stray value (free text, an id) can never ride along: closed sets only', async () => {
    const { A } = await load();
    A.tipGuideStarted({ guide: 'Rosa 550e8400-e29b-41d4-a716-446655440001' });
    A.tipShown({ guide: 'today', index: 1, remindersState: 'granted' } as never);
    A.tipGuideFinished({ guide: 'today', outcome: 'bogus' as never, lastIndex: 9999, tipCount: Number.NaN });
    expect(JSON.stringify(capture.mock.calls)).not.toMatch(/Rosa|550e8400/);
    expect(lastProps('tip_shown')).toEqual({ guide: 'today', index: 1 });
    expect(lastProps('tip_guide_finished')).toEqual({ guide: 'today', outcome: 'done', last_index: 10, tip_count: 0 });
  });
});

describe('replay, form guides and interrupted events', () => {
  it('POSITIVE: tips_replay_tapped, tip_guide_interrupted (with started) and tip_guide_started.replay carry exactly their properties', async () => {
    const { A } = await load();
    A.tipsReplayTapped({ surface: 'form', guide: 'form_task' });
    A.tipGuideInterrupted({ guide: 'today', atIndex: 1, reason: 'timeout', started: false });
    A.tipGuideStarted({ guide: 'care_nav', replay: true });
    expect(lastProps('tips_replay_tapped')).toEqual({ surface: 'form', guide: 'form_task' });
    expect(lastProps('tip_guide_interrupted')).toEqual({ started: false, guide: 'today', at_index: 1, reason: 'timeout' });
    expect(lastProps('tip_guide_started')).toEqual({ guide: 'care_nav', replay: true });
  });

  it('NEGATIVE: free text and unknown values are clamped; replay is false unless exactly true', async () => {
    const { A } = await load();
    A.tipsReplayTapped({ surface: 'Rosa' as never, guide: 'Rosa 550e8400' });
    A.tipGuideInterrupted({ guide: 'x', atIndex: 1, reason: 'Rosa' as never, started: 'yes' as never });
    A.tipGuideStarted({ guide: 'today', replay: 'yes' as never });
    expect(JSON.stringify(capture.mock.calls)).not.toMatch(/Rosa|550e8400/);
    expect(lastProps('tips_replay_tapped')).toEqual({ surface: 'today', guide: 'unknown' });
    expect(lastProps('tip_guide_interrupted')).toEqual({ started: false, guide: 'unknown', at_index: 1, reason: 'navigation' });
    expect(lastProps('tip_guide_started')).toEqual({ guide: 'today', replay: false });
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

describe('nav_selected week_layout (mobile twin; web Week is always the grid)', () => {
  it('POSITIVE: a calendar_range tap to week carries week_layout grid', async () => {
    const { A } = await load();
    capture.mockClear();
    A.navSelected({ level: 'calendar_range', to: 'week', from: 'day' });
    expect(capture.mock.calls).toEqual([
      ['nav_selected', { level: 'calendar_range', to: 'week', from: 'day', method: 'tap', week_layout: 'grid' }],
    ]);
  });
  it('NEGATIVE: Month, and other levels, carry no week_layout', async () => {
    const { A } = await load();
    capture.mockClear();
    A.navSelected({ level: 'calendar_range', to: 'month', from: 'week' });
    A.navSelected({ level: 'care_tab', to: 'tasks', from: 'meds' });
    for (const [, props] of capture.mock.calls) expect('week_layout' in (props as object)).toBe(false);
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

describe('final model events (period, note, toggle)', () => {
  it('POSITIVE: tips_period_ended_note_shown, tips_note_action and tips_toggled carry exactly their properties', async () => {
    const { A } = await load();
    A.tipsPeriodEndedNoteShown();
    A.tipsNoteAction({ action: 'open_settings' });
    A.tipsToggled({ enabled: true, surface: 'settings' });
    expect(capture.mock.calls).toEqual([
      ['tips_period_ended_note_shown', {}],
      ['tips_note_action', { action: 'open_settings' }],
      ['tips_toggled', { enabled: true, surface: 'settings' }],
    ]);
  });
  it('NEGATIVE: the removed events do not exist (tip_acted, tips_moved_note_shown) and an unknown note action is clamped', async () => {
    const { A } = await load();
    expect((A as Record<string, unknown>).tipActed).toBeUndefined();
    expect((A as Record<string, unknown>).tipsMovedNoteShown).toBeUndefined();
    A.tipsNoteAction({ action: 'Rosa' as never });
    expect(lastProps('tips_note_action')).toEqual({ action: 'dismiss' });
  });
});

describe('parity with mobile', () => {
  it('POSITIVE: tips_toggled carries today / first_run / settings', async () => {
    const { A } = await load();
    A.tipsToggled({ enabled: true, surface: 'today' });
    A.tipsToggled({ enabled: false, surface: 'first_run' });
    A.tipsToggled({ enabled: true, surface: 'settings' });
    expect(capture.mock.calls.map((c) => c[1])).toEqual([
      { enabled: true, surface: 'today' },
      { enabled: false, surface: 'first_run' },
      { enabled: true, surface: 'settings' },
    ]);
  });
  it('NEGATIVE: tips_toggled clamps a stray surface to settings', async () => {
    const { A } = await load();
    A.tipsToggled({ enabled: true, surface: 'Rosa' as never });
    expect(lastProps('tips_toggled')).toEqual({ enabled: true, surface: 'settings' });
  });
  it('NEGATIVE: the removed properties and events are gone (includes_menu_bar, tips_mode, reminders_state, tip_guide_not_started)', async () => {
    const { A } = await load();
    A.tipGuideStarted({ guide: 'today', nextUpKind: 'dose', includesMenuBar: true, tipsMode: 'on' } as never);
    A.tipsOfferShown({ surface: 'today', tipsMode: 'ask' } as never);
    A.tipGuideFinished({ guide: 'today', outcome: 'done', lastIndex: 2, tipCount: 4, includesMenuBar: true } as never);
    expect(capture.mock.calls).toEqual([
      ['tip_guide_started', { guide: 'today', replay: false, next_up_kind: 'dose' }],
      ['tips_offer_shown', { surface: 'today' }],
      ['tip_guide_finished', { guide: 'today', outcome: 'done', last_index: 2, tip_count: 4 }],
    ]);
    expect((A as Record<string, unknown>).tipGuideNotStarted).toBeUndefined();
  });
  it('POSITIVE: circle_color_changed accepts the 14 palette keys, hue and none', async () => {
    const { A } = await load();
    for (const color of ['moss', 'coral', 'dusk', 'clay', 'forest', 'amber', 'sea', 'indigo', 'plum', 'berry', 'rust', 'ochre', 'olive', 'slate', 'hue', 'none']) {
      A.circleColorChanged({ color, role: 'owner', cleared: color === 'none' });
      expect(lastProps('circle_color_changed')?.color).toBe(color);
    }
  });
  it('NEGATIVE: circle_color_changed maps anything else (a hue string, free text, an id) to hue', async () => {
    const { A } = await load();
    for (const color of ['hue:210', 'Rosa', 'abc', '550e8400', 'purple', '']) {
      A.circleColorChanged({ color, role: 'manager', cleared: false });
      expect(lastProps('circle_color_changed')).toEqual({ color: 'hue', role: 'manager', cleared: false });
    }
    expect(JSON.stringify(capture.mock.calls)).not.toMatch(/Rosa|550e8400/);
  });
  it('the palette list equals the Avatar palette (mobile list + 2 specials)', async () => {
    const { A } = await load();
    const { AVATAR_COLOR_KEYS, AVATAR_EXTRA_COLORS } = await import('@/components/ui/Avatar');
    for (const color of [...AVATAR_COLOR_KEYS, ...Object.keys(AVATAR_EXTRA_COLORS)]) {
      A.circleColorChanged({ color, role: 'owner', cleared: false });
      expect(lastProps('circle_color_changed')?.color, color).toBe(color);
    }
  });
});
