import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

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
      tipGuideInterrupted: vi.fn(),
      tipBack: vi.fn(),
      tipsToggled: vi.fn(),
      tipsOfferAnswered: vi.fn(),
    },
  };
});

import { patchTips } from '@/api/tips';
import { Analytics } from '@/lib/analytics';
import { readTipsEnabled } from '@/lib/tipsFlag';
import { GUIDES, cardButtonsStacked } from '../guides';
import {
  __resetTipsStoreForTests,
  adoptUser,
  announceTip,
  beginGuide,
  dropCurrentTip,
  dropUnfindableFrom,
  finishGuide,
  flushTips,
  guidesMayAutoStart,
  interruptGuide,
  mergeSeen,
  nextTip,
  prevTip,
  setTipsEnabled,
  useTipsStore,
} from '../tipsStore';
import { recordScroll } from '../scrollRestore';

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
    expect(readTipsEnabled()).toBe(true);
  });

  it('NEGATIVE: an OLD backend (no tips fields) means tips off and no switches', () => {
    adoptUser('u1', {});
    expect(state().supported).toBe(false);
    expect(readTipsEnabled()).toBe(false);
    setTipsEnabled(true); // nothing to write to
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
    window.localStorage.setItem('cc:tips:force', 'off');
    expect(readTipsEnabled()).toBe(false);
    window.localStorage.removeItem('cc:tips:force');
    expect(readTipsEnabled()).toBe(true);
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
    expect(Analytics.tipGuideStarted).toHaveBeenCalledWith({ guide: 'form_medication', replay: false });
    expect(Analytics.tipShown).toHaveBeenCalledTimes(1);
    expect(Analytics.tipShown).toHaveBeenLastCalledWith({ guide: 'form_medication', index: 1 });
    nextTip();
    announceTip();
    nextTip();
    announceTip();
    expect(Analytics.tipShown).toHaveBeenLastCalledWith({ guide: 'form_medication', index: 3 });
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
    beginGuide('form_task', [...GUIDES.form_task.tips]);
    expect(state().active?.guide).toBe('today');
    announceTip();
    interruptGuide();
    beginGuide('form_task', []);
    expect(state().active).toBeNull();
    expect(Analytics.tipGuideStarted).toHaveBeenCalledTimes(1);
  });
});

describe('the Tips switch', () => {
  beforeEach(() => adoptUser('u1', { ...SERVER, tips_seen: { today: 'skipped', menu_bar: 'done' } }));

  it('POSITIVE: turning it back ON tells the server with enabled:true only (no reset_skipped) and keeps skipped guides skipped', async () => {
    setTipsEnabled(false);
    setTipsEnabled(true);
    expect(state().seen).toEqual({ today: 'skipped', menu_bar: 'done' });
    expect(Analytics.tipsToggled).toHaveBeenCalledWith({ enabled: false, surface: 'settings' });
    expect(Analytics.tipsToggled).toHaveBeenCalledWith({ enabled: true, surface: 'settings' });
    await vi.advanceTimersByTimeAsync(0);
    expect(patch).toHaveBeenLastCalledWith({ enabled: true });
  });

  it('POSITIVE: OFF closes a guide in flight without marking it', () => {
    beginGuide('today', [...GUIDES.today.tips]);
    setTipsEnabled(false);
    expect(state().active).toBeNull();
    expect(state().seen.today).toBe('skipped'); // untouched: it was skipped before
    expect(readTipsEnabled()).toBe(false);
  });

  it('NEGATIVE: a guide marked done never replays on the switch', () => {
    setTipsEnabled(false);
    setTipsEnabled(true);
    expect(state().seen.menu_bar).toBe('done');
  });

  it('NEGATIVE: the client clock never ends a period: a past tips_row_until in mode on still allows guides (the server decides)', () => {
    adoptUser('u1', { ...SERVER, tips_mode: 'on', tips_row_until: '2000-01-01T00:00:00Z' } as never);
    expect(guidesMayAutoStart()).toBe(true);
  });
});

describe('write-through with retry', () => {
  beforeEach(() => adoptUser('u1', SERVER));

  it('POSITIVE: a write that gets no answer stays pending and is retried on the ladder until it lands', async () => {
    const noAnswer = Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' });
    patch.mockRejectedValueOnce(noAnswer).mockRejectedValueOnce(noAnswer);
    setTipsEnabled(false);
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
    setTipsEnabled(false);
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
    setTipsEnabled(false);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(200000);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(state().pending).toBeNull();
    expect(refetch).toHaveBeenCalled();
  });

  it('POSITIVE: rate limiting (429) is retried later, not dropped', async () => {
    patch.mockRejectedValueOnce(Object.assign(new Error('slow down'), { response: { status: 429 } }));
    setTipsEnabled(false);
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

// ── guide runs: started, interrupted, finished ──
describe('guide runs: started, interrupted, finished', () => {
  beforeEach(() => {
    vi.useRealTimers();
    patch.mockImplementation(async (b) => ({ tips_enabled: true, tips_seen: b.seen ?? {}, tips_row_until: null }) as never);
  });
  const st = () => useTipsStore.getState();
  const SERVER = { tips_enabled: true, tips_seen: {}, tips_row_until: '2099-01-01T00:00:00Z', tips_mode: 'on' };
  const todaySteps = () => [...GUIDES.today.tips];

  beforeEach(() => {
    window.localStorage.clear();
    __resetTipsStoreForTests();
    vi.clearAllMocks();
    adoptUser('u1', SERVER as never);
  });
  afterEach(() => vi.restoreAllMocks());

  describe('tip_guide_interrupted carries `started`', () => {
    it('POSITIVE a guide that closes before its first tip is drawn is interrupted with started:false (no tip_guide_started)', () => {
      beginGuide('form_medication', [...GUIDES.form_medication.tips]);
      interruptGuide('blocker');
      expect(Analytics.tipGuideInterrupted).toHaveBeenCalledWith({ guide: 'form_medication', atIndex: 1, reason: 'blocker', started: false });
      expect(Analytics.tipGuideStarted).not.toHaveBeenCalled();
    });

    it('POSITIVE the only tip timing out before it was drawn is interrupted (timeout, started:false)', () => {
      beginGuide('form_task', GUIDES.form_task.tips.slice(0, 1));
      dropCurrentTip('timeout');
      expect(Analytics.tipGuideInterrupted).toHaveBeenCalledWith({ guide: 'form_task', atIndex: 1, reason: 'timeout', started: false });
    });

    it('NEGATIVE once the first tip was drawn the end says started:true', () => {
      beginGuide('form_medication', [...GUIDES.form_medication.tips]);
      announceTip();
      interruptGuide('navigation');
      expect(Analytics.tipGuideStarted).toHaveBeenCalledTimes(1);
      expect(Analytics.tipGuideInterrupted).toHaveBeenCalledWith({ guide: 'form_medication', atIndex: 1, reason: 'navigation', started: true });
    });

    it('NEGATIVE a stalled run does not make the NEXT run look started: the new run is judged on its own', () => {
      beginGuide('form_medication', [...GUIDES.form_medication.tips]);
      announceTip();
      interruptGuide('navigation'); // run 1 started
      beginGuide('form_medication', [...GUIDES.form_medication.tips]);
      interruptGuide('blocker'); // run 2 never drew a tip
      expect(vi.mocked(Analytics.tipGuideInterrupted).mock.calls.map((c) => c[0].started)).toEqual([true, false]);
    });
  });

  describe('item 1: the start event carries replay', () => {
    it('POSITIVE a replay run reports replay:true; NEGATIVE a normal run reports replay:false', () => {
      beginGuide('form_task', [...GUIDES.form_task.tips], { replay: true });
      announceTip();
      expect(Analytics.tipGuideStarted).toHaveBeenLastCalledWith(expect.objectContaining({ guide: 'form_task', replay: true }));
      finishGuide('skipped');
      beginGuide('form_appointment', [...GUIDES.form_appointment.tips]);
      announceTip();
      expect(Analytics.tipGuideStarted).toHaveBeenLastCalledWith(expect.objectContaining({ guide: 'form_appointment', replay: false }));
    });

    it('POSITIVE a replay may begin a guide abandoned earlier in the session; NEGATIVE a normal start may not', () => {
      beginGuide('form_task', GUIDES.form_task.tips.slice(0, 1));
      dropCurrentTip('timeout');
      beginGuide('form_task', [...GUIDES.form_task.tips]);
      expect(st().active).toBeNull();
      beginGuide('form_task', [...GUIDES.form_task.tips], { replay: true });
      expect(st().active?.guide).toBe('form_task');
    });
  });

  describe('Today is one guide: finishing or skipping it writes today AND menu_bar', () => {
    it('POSITIVE Done and Skip each write both keys, whatever was drawn', () => {
      beginGuide('today', todaySteps());
      announceTip(); // only the first page tip was drawn
      finishGuide('done');
      expect(st().seen).toEqual({ today: 'done', menu_bar: 'done' });
      window.localStorage.clear();
      __resetTipsStoreForTests();
      adoptUser('u1', SERVER as never);
      beginGuide('today', todaySteps());
      finishGuide('skipped');
      expect(st().seen).toEqual({ today: 'skipped', menu_bar: 'skipped' });
    });

    it('NEGATIVE a form guide writes only its own key', () => {
      beginGuide('form_task', [...GUIDES.form_task.tips]);
      finishGuide('done');
      expect(st().seen).toEqual({ form_task: 'done' });
    });
  });
});

// ── store edge cases: kill switch, offline writes, interruption, scroll ──
describe('store edge cases: kill switch, offline writes, interruption, scroll', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });
  const st = () => useTipsStore.getState();
  const SERVER = { tips_enabled: true, tips_seen: {}, tips_row_until: '2099-01-01T00:00:00Z' };

  beforeEach(() => {
    window.localStorage.clear();
    __resetTipsStoreForTests();
    vi.clearAllMocks();
  });
  afterEach(() => vi.restoreAllMocks());

  describe('review items on web: kill switch, hydration order, offline writes, modes', () => {
    it('(4) NEGATIVE the kill switch survives a reload: a cached state that says supported:false is never re-enabled by hydration', () => {
      window.localStorage.setItem('cc:tips:u1', JSON.stringify({ enabled: true, seen: {}, pending: null, supported: false }));
      adoptUser('u1', null); // user known, no server read yet: hydrate from the cache
      expect(st().supported).toBe(false);
      expect(guidesMayAutoStart()).toBe(false);
    });

    it('(4) NEGATIVE the cache says supported:true, then the server says tips_supported:false: the server verdict stands', () => {
      window.localStorage.setItem('cc:tips:u1', JSON.stringify({ enabled: true, seen: {}, pending: null, supported: true, mode: 'on' }));
      adoptUser('u1', null);
      expect(st().supported).toBe(true);
      adoptUser('u1', { ...SERVER, tips_supported: false, tips_mode: 'on' } as never);
      expect(st().supported).toBe(false);
      expect(guidesMayAutoStart()).toBe(false);
    });

    it('(5) a pending write (guide finished offline, tab reopened offline) is restored and the guide does not replay', () => {
      window.localStorage.setItem(
        'cc:tips:u1',
        JSON.stringify({ enabled: true, seen: { today: 'done', menu_bar: 'done' }, pending: { seen: { today: 'done', menu_bar: 'done' } }, supported: true, mode: 'on' })
      );
      adoptUser('u1', null);
      expect(st().pending).toEqual({ seen: { today: 'done', menu_bar: 'done' } });
      expect(st().seen).toMatchObject({ today: 'done', menu_bar: 'done' });
      // The server read lands but does not know yet: the pending write is laid over it.
      adoptUser('u1', SERVER as never);
      expect(st().seen).toMatchObject({ today: 'done', menu_bar: 'done' });
    });

    it('(9) the mode is persisted: `ask` cannot auto-start before /users/me lands; a stale `ask` after the person answered is ignored', () => {
      window.localStorage.setItem('cc:tips:u1', JSON.stringify({ enabled: true, seen: {}, pending: null, supported: true, mode: 'ask' }));
      adoptUser('u1', null);
      expect(st().mode).toBe('ask');
      expect(guidesMayAutoStart()).toBe(false);
      // Answered locally, then a stale read still says ask: the answer stands for the session.
      window.localStorage.setItem('cc:tips:u1', JSON.stringify({ enabled: true, seen: {}, pending: null, supported: true, mode: 'ask', answered: true }));
      __resetTipsStoreForTests();
      adoptUser('u1', null);
      adoptUser('u1', { ...SERVER, tips_mode: 'ask' } as never);
      expect(st().answered).toBe(true);
      expect(guidesMayAutoStart()).toBe(true);
    });
  });

  describe('review items on web: analytics, interruption and scroll', () => {
    const tips = () => [...GUIDES.form_medication.tips];
    beforeEach(() => adoptUser('u1', SERVER as never));

    it('(14) nothing is announced for a tip that is not drawn; started fires with the first drawn tip; a Back revisit does not re-fire tip_shown', () => {
      beginGuide('form_medication', tips());
      expect(Analytics.tipGuideStarted).not.toHaveBeenCalled();
      expect(Analytics.tipShown).not.toHaveBeenCalled();
      announceTip();
      nextTip();
      announceTip();
      prevTip();
      announceTip();
      expect(Analytics.tipShown).toHaveBeenCalledTimes(2);
      expect(Analytics.tipGuideStarted).toHaveBeenCalledTimes(1);
    });

    it('(14) tip_guide_interrupted carries the reason: navigation, blocker, and timeout / target_lost when no tip is left', () => {
      // (Interrupted always follows a DRAWN first tip: announceTip() is the overlay drawing it. See the not_started tests.)
      beginGuide('form_medication', tips());
      announceTip();
      interruptGuide('navigation');
      expect(Analytics.tipGuideInterrupted).toHaveBeenLastCalledWith({ guide: 'form_medication', atIndex: 1, reason: 'navigation', started: true });
      beginGuide('form_medication', tips().slice(0, 1));
      announceTip();
      interruptGuide('blocker');
      expect(Analytics.tipGuideInterrupted).toHaveBeenLastCalledWith({ guide: 'form_medication', atIndex: 1, reason: 'blocker', started: true });
      beginGuide('form_medication', tips().slice(0, 1));
      announceTip();
      dropCurrentTip('timeout');
      expect(Analytics.tipGuideInterrupted).toHaveBeenLastCalledWith({ guide: 'form_medication', atIndex: 1, reason: 'timeout', started: true });
      // (A guide abandoned by timeout is not re-offered in this session, so the next reason uses another guide.)
      beginGuide('form_appointment', [...GUIDES.form_appointment.tips].slice(0, 1));
      announceTip();
      dropCurrentTip('target_lost');
      expect(Analytics.tipGuideInterrupted).toHaveBeenLastCalledWith({ guide: 'form_appointment', atIndex: 1, reason: 'target_lost', started: true });
      expect(st().seen.form_medication).toBeUndefined();
    });

    function panel() {
      const scrollTo = vi.fn();
      const el = document.createElement('div');
      el.style.overflowY = 'auto';
      Object.defineProperty(el, 'scrollHeight', { value: 2000, configurable: true });
      Object.defineProperty(el, 'clientHeight', { value: 500, configurable: true });
      el.scrollTo = scrollTo as never;
      const target = document.createElement('button');
      el.appendChild(target);
      document.body.appendChild(el);
      return { el, target, scrollTo };
    }

    it.each([
      ['done', () => finishGuide('done'), true],
      ['skipped', () => finishGuide('skipped'), true],
      ['interrupted by navigation', () => interruptGuide('navigation'), false],
      ['interrupted by a blocker', () => interruptGuide('blocker'), false],
    ])('(8) scroll is restored only on done and skipped: %s', (_n, end, restores) => {
      const { el, target, scrollTo } = panel();
      beginGuide('form_medication', tips());
      recordScroll([target]);
      el.scrollTop = 900;
      end();
      expect(scrollTo.mock.calls.length > 0).toBe(restores);
      el.remove();
    });
  });

  describe('(15) the card buttons stack when they do not fit, with the longest label of every locale', () => {
    it.each(['en', 'es', 'de', 'fr', 'it', 'pt'])('%s: at a 320px screen (288px card) the layout is stacked exactly when the estimate overflows', (loc) => {
      const tips = JSON.parse(readFileSync(resolve(__dirname, `../../i18n/${loc}/common.json`), 'utf8')).tips;
      const longest = [tips.next, tips.done].sort((a: string, b: string) => b.length - a.length)[0] as string;
      const stacked = cardButtonsStacked(288, longest, tips.back);
      const needed = (longest.length + tips.back.length) * 9 + 96;
      expect(stacked).toBe(needed > 288 - 32);
      // A long label always stacks; a short pair never does at a normal width.
      expect(cardButtonsStacked(288, 'Erinnerungen aktivieren', 'Zurück')).toBe(true);
      expect(cardButtonsStacked(360, 'Next', 'Back')).toBe(false);
      expect(cardButtonsStacked(200, 'Next', null)).toBe(true);
    });
  });

  describe('second review: restart loops, stacked waits, old caches, skipped accounts', () => {
    beforeEach(() => adoptUser('u1', SERVER as never));
    const today = () => [...GUIDES.today.tips];

    it('(1) Done records today and menu_bar together', () => {
      beginGuide('today', today().slice(0, 2));
      announceTip();
      finishGuide('done');
      expect(st().seen).toEqual({ today: 'done', menu_bar: 'done' });
    });

    it('(2) a guide that ended by timeout or target_lost is not offered again in this session (no restart loop)', () => {
      beginGuide('form_medication', GUIDES.form_medication.tips.slice(0, 1));
      announceTip();
      dropCurrentTip('timeout');
      expect(st().active).toBeNull();
      beginGuide('form_medication', [...GUIDES.form_medication.tips]);
      expect(st().active).toBeNull();
      expect(Analytics.tipGuideInterrupted).toHaveBeenCalledTimes(1);
      // Another guide is unaffected; a finished or skipped guide is not "abandoned".
      beginGuide('form_task', [...GUIDES.form_task.tips]);
      expect(st().active?.guide).toBe('form_task');
    });

    it('(3) one pass drops every later tip whose target cannot be found; findable ones stay; no stacked waits', () => {
      const present = document.createElement('button');
      present.setAttribute('data-tip-target', 'tab_health');
      present.getBoundingClientRect = () => ({ width: 40, height: 40, x: 0, y: 0, top: 0, left: 0, right: 40, bottom: 40 }) as DOMRect;
      document.body.appendChild(present);
      // Today's list: the first tips and `tab_care`, `tab_new` have no node; `tab_health` is present; `tab_ask` is absent.
      beginGuide('today', today());
      for (let i = 0; i < 4; i += 1) nextTip(); // index 4 = inbox_bell (absent)
      dropUnfindableFrom('timeout');
      const ids = st().active!.steps.map((s) => s.id);
      expect(ids).toContain('tab_health');
      expect(ids).not.toContain('tab_care');
      expect(ids).not.toContain('tab_new');
      expect(ids).not.toContain('tab_ask');
      expect(ids).not.toContain('inbox');
      present.remove();
    });

    it('(4) a cache from the previous build (no `supported` / `mode`) starts nothing and shows nothing until the server answers', () => {
      __resetTipsStoreForTests();
      window.localStorage.setItem('cc:tips:u1', JSON.stringify({ enabled: true, seen: {}, pending: null }));
      adoptUser('u1', null);
      expect(st().supported).toBe(false);
      expect(guidesMayAutoStart()).toBe(false);
      adoptUser('u1', { ...SERVER, tips_mode: 'on' } as never);
      expect(st().supported).toBe(true);
      expect(guidesMayAutoStart()).toBe(true);
    });
  });
});
