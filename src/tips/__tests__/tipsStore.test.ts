import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/api/tips', () => ({ patchTips: vi.fn(), TIPS_PATH: '/users/me/tips' }));
vi.mock('@/lib/analytics', async () => {
  const actual = await vi.importActual<typeof import('@/lib/analytics')>('@/lib/analytics');
  return {
    ...actual,
    Analytics: {
      ...actual.Analytics,
      tipGuideStarted: vi.fn(),
      tipShown: vi.fn(),
      tipGuideFinished: vi.fn(),
      tipsToggled: vi.fn(),
    },
  };
});

import { patchTips } from '@/api/tips';
import { Analytics } from '@/lib/analytics';
import { GUIDES } from '../guides';
import { tipsRowVisible } from '../TipsRow';
import {
  __resetTipsStoreForTests,
  adoptUser,
  announceTip,
  beginGuide,
  finishGuide,
  FORCE_KEY,
  flushTips,
  interruptGuide,
  mergeSeen,
  nextTip,
  setTipsEnabled,
  tipsEffectivelyEnabled,
  useTipsStore,
} from '../tipsStore';

const patch = vi.mocked(patchTips);
const state = () => useTipsStore.getState();
const SERVER = { tips_enabled: true, tips_seen: {}, tips_row_until: '2099-01-01T00:00:00Z' };

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  __resetTipsStoreForTests();
  vi.clearAllMocks();
  patch.mockResolvedValue({ tips_enabled: true, tips_seen: {}, tips_row_until: '2099-01-01T00:00:00Z' });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('adopting the account', () => {
  it('POSITIVE: GET /users/me fields become the state', () => {
    adoptUser('u1', { tips_enabled: true, tips_seen: { today: 'done' }, tips_row_until: '2099-01-01T00:00:00Z' });
    expect(state()).toMatchObject({ supported: true, enabled: true, seen: { today: 'done' } });
    expect(tipsEffectivelyEnabled()).toBe(true);
  });

  it('NEGATIVE: an OLD backend (no tips fields) means tips off and no switches', () => {
    adoptUser('u1', {});
    expect(state().supported).toBe(false);
    expect(tipsEffectivelyEnabled()).toBe(false);
    expect(tipsRowVisible({ supported: state().supported, rowUntil: state().rowUntil, now: Date.now() })).toBe(false);
    setTipsEnabled(true, 'settings'); // nothing to write to
    expect(patch).not.toHaveBeenCalled();
  });

  it('NEGATIVE: another profile response without the fields never wipes the state', () => {
    adoptUser('u1', { ...SERVER, tips_seen: { today: 'done' } });
    adoptUser('u1', {}); // e.g. a PATCH /users/me answer
    expect(state()).toMatchObject({ supported: true, enabled: true, seen: { today: 'done' } });
  });

  it('NEGATIVE: a different person never inherits the last one (memory is cleared)', () => {
    adoptUser('u1', { ...SERVER, tips_seen: { today: 'done' } });
    adoptUser('u2', { tips_enabled: false, tips_seen: {}, tips_row_until: null });
    expect(state()).toMatchObject({ userId: 'u2', enabled: false, seen: {} });
  });

  it('NEGATIVE: the e2e override forces tips off whatever the account says', () => {
    adoptUser('u1', SERVER);
    window.localStorage.setItem(FORCE_KEY, 'off');
    expect(tipsEffectivelyEnabled()).toBe(false);
    window.localStorage.removeItem(FORCE_KEY);
    expect(tipsEffectivelyEnabled()).toBe(true);
  });

  it('NEGATIVE: an unknown guide id or value from the server is dropped', () => {
    expect(mergeSeen({ today: 'done', bogus: 'done', menu_bar: 'weird' }, undefined)).toEqual({ today: 'done' });
  });

  it('done wins over skipped when two devices merge', () => {
    expect(mergeSeen({ today: 'skipped' }, { today: 'done' })).toEqual({ today: 'done' });
    expect(mergeSeen({ today: 'done' }, { today: 'skipped' })).toEqual({ today: 'done' });
  });
});

describe('the guide lifecycle and its analytics', () => {
  beforeEach(() => adoptUser('u1', SERVER));

  it('POSITIVE: Next advances, the last tip finishes as done, one write, events fire', async () => {
    beginGuide('form_medication', [...GUIDES.form_medication.tips]);
    // Nothing is announced until a tip is actually DRAWN (the overlay calls announceTip).
    expect(Analytics.tipGuideStarted).not.toHaveBeenCalled();
    expect(Analytics.tipShown).not.toHaveBeenCalled();
    announceTip();
    announceTip(); // the same tip again (a re-render): not announced twice
    expect(Analytics.tipGuideStarted).toHaveBeenCalledWith({ guide: 'form_medication', tipsMode: null });
    expect(Analytics.tipShown).toHaveBeenCalledTimes(1);
    expect(Analytics.tipShown).toHaveBeenLastCalledWith({ guide: 'form_medication', index: 1 });
    nextTip();
    announceTip();
    nextTip();
    announceTip();
    // The third tip is the Reminders tip: only it carries reminders_state, and on web it is always n_a.
    expect(Analytics.tipShown).toHaveBeenLastCalledWith({ guide: 'form_medication', index: 3, remindersState: 'n_a' });
    expect(vi.mocked(Analytics.tipShown).mock.calls[0][0]).not.toHaveProperty('remindersState');
    nextTip();
    expect(Analytics.tipGuideFinished).toHaveBeenCalledWith({
      guide: 'form_medication',
      outcome: 'done',
      lastIndex: 3,
      tipCount: 3,
    });
    expect(state().active).toBeNull();
    expect(state().seen.form_medication).toBe('done');
    await vi.advanceTimersByTimeAsync(0);
    expect(patch).toHaveBeenCalledWith({ seen: { form_medication: 'done' } });
  });

  it('POSITIVE: tip_count is the number of tips the viewer actually had (dropped targets adjust it)', () => {
    beginGuide('today', GUIDES.today.tips.slice(1));
    finishGuide('skipped');
    expect(Analytics.tipGuideFinished).toHaveBeenCalledWith({
      guide: 'today',
      outcome: 'skipped',
      lastIndex: 1,
      tipCount: GUIDES.today.tips.length - 1,
    });
    // Today's guide is also the navigation guide: skipping it records BOTH ids.
    expect(state().seen).toMatchObject({ today: 'skipped', menu_bar: 'skipped' });
  });

  it('POSITIVE: acting on the control ends the guide as acted and counts as done', () => {
    beginGuide('today', [...GUIDES.today.tips]);
    finishGuide('acted');
    expect(state().seen.today).toBe('done');
    expect(Analytics.tipGuideFinished).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'acted' }));
  });

  it('NEGATIVE: an interrupted guide (dialog on top, navigation) is never marked and sends no write', async () => {
    beginGuide('today', [...GUIDES.today.tips]);
    interruptGuide();
    expect(state().seen.today).toBeUndefined();
    expect(Analytics.tipGuideFinished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10);
    expect(patch).not.toHaveBeenCalled();
  });

  it('NEGATIVE: no second guide starts while one is up; no steps means no guide and no event', () => {
    beginGuide('today', [...GUIDES.today.tips]);
    beginGuide('menu_bar', [...GUIDES.menu_bar.tips]);
    expect(state().active?.guide).toBe('today');
    announceTip();
    interruptGuide();
    beginGuide('menu_bar', []);
    expect(state().active).toBeNull();
    expect(Analytics.tipGuideStarted).toHaveBeenCalledTimes(1);
  });
});

describe('the Tips switch', () => {
  beforeEach(() => adoptUser('u1', { ...SERVER, tips_seen: { today: 'skipped', menu_bar: 'done' } }));

  it('POSITIVE: turning it back ON replays skipped guides, keeps done ones, and tells the server', async () => {
    setTipsEnabled(false, 'today');
    setTipsEnabled(true, 'settings');
    expect(state().seen).toEqual({ menu_bar: 'done' });
    expect(Analytics.tipsToggled).toHaveBeenCalledWith({ enabled: false, surface: 'today' });
    expect(Analytics.tipsToggled).toHaveBeenCalledWith({ enabled: true, surface: 'settings' });
    await vi.advanceTimersByTimeAsync(0);
    expect(patch).toHaveBeenLastCalledWith({ enabled: true, reset_skipped: true });
  });

  it('POSITIVE: OFF closes a guide in flight without marking it', () => {
    beginGuide('today', [...GUIDES.today.tips]);
    setTipsEnabled(false, 'today');
    expect(state().active).toBeNull();
    expect(state().seen.today).toBe('skipped'); // untouched: it was skipped before
    expect(tipsEffectivelyEnabled()).toBe(false);
  });

  it('NEGATIVE: a guide marked done never replays on the switch', () => {
    setTipsEnabled(false, 'settings');
    setTipsEnabled(true, 'settings');
    expect(state().seen.menu_bar).toBe('done');
  });

  it('POSITIVE: the Today row follows the day-30 window', () => {
    const now = Date.parse('2026-12-01T00:00:00Z');
    expect(tipsRowVisible({ supported: true, rowUntil: '2026-12-02T00:00:00Z', now })).toBe(true);
    // NEGATIVE: past the window, no row; no date, no row.
    expect(tipsRowVisible({ supported: true, rowUntil: '2026-11-30T00:00:00Z', now })).toBe(false);
    expect(tipsRowVisible({ supported: true, rowUntil: null, now })).toBe(false);
  });
});

describe('write-through with retry', () => {
  beforeEach(() => adoptUser('u1', SERVER));

  it('POSITIVE: a write that gets no answer stays pending and is retried on the ladder until it lands', async () => {
    const noAnswer = Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' });
    patch.mockRejectedValueOnce(noAnswer).mockRejectedValueOnce(noAnswer);
    setTipsEnabled(false, 'settings');
    await vi.advanceTimersByTimeAsync(0);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(state().pending).toEqual({ enabled: false });
    expect(state().enabled).toBe(false); // optimistic: the UI never loses the choice
    await vi.advanceTimersByTimeAsync(5000);
    expect(patch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(15000);
    expect(patch).toHaveBeenCalledTimes(3);
    expect(state().pending).toBeNull();
  });

  it('POSITIVE: the pending write survives a reload (localStorage) and is sent again', async () => {
    const noAnswer = Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' });
    patch.mockRejectedValue(noAnswer);
    setTipsEnabled(false, 'settings');
    await vi.advanceTimersByTimeAsync(0);
    __resetTipsStoreForTests();
    patch.mockReset();
    patch.mockResolvedValue({ tips_enabled: false, tips_seen: {}, tips_row_until: null });
    adoptUser('u1', {}); // a fresh load: restores the cache first
    await vi.advanceTimersByTimeAsync(0);
    expect(patch).toHaveBeenCalledWith({ enabled: false });
  });

  it('NEGATIVE: a refusal (400) is never retried; the account is re-read instead', async () => {
    const refetch = vi.fn();
    const { setTipsRefetch } = await import('../tipsStore');
    setTipsRefetch(refetch);
    patch.mockRejectedValue(Object.assign(new Error('bad'), { response: { status: 400 } }));
    setTipsEnabled(false, 'settings');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(200000);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(state().pending).toBeNull();
    expect(refetch).toHaveBeenCalled();
  });

  it('POSITIVE: rate limiting (429) is retried later, not dropped', async () => {
    patch.mockRejectedValueOnce(Object.assign(new Error('slow down'), { response: { status: 429 } }));
    setTipsEnabled(false, 'settings');
    await vi.advanceTimersByTimeAsync(0);
    expect(state().pending).not.toBeNull();
    await vi.advanceTimersByTimeAsync(5000);
    expect(patch).toHaveBeenCalledTimes(2);
  });

  it('flushTips with nothing pending sends nothing', async () => {
    await flushTips();
    expect(patch).not.toHaveBeenCalled();
  });
});
