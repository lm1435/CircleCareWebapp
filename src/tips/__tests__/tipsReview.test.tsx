import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { cardButtonsStacked } from '../guides';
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
    },
  };
});

import { Analytics } from '@/lib/analytics';
import { GUIDES } from '../guides';
import {
  __resetTipsStoreForTests,
  adoptUser,
  announceTip,
  beginGuide,
  dropCurrentTip,
  dropUnfindableFrom,
  finishGuide,
  guidesMayAutoStart,
  hydrateTips,
  interruptGuide,
  nextTip,
  prevTip,
  useTipsStore,
} from '../tipsStore';
import { recordScroll } from '../scrollRestore';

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
    window.localStorage.setItem('cc:tips:u1', JSON.stringify({ enabled: true, seen: {}, rowUntil: null, todayVisits: 0, pending: null, supported: false }));
    adoptUser('u1', null); // user known, no server read yet: hydrate from the cache
    expect(st().supported).toBe(false);
    expect(guidesMayAutoStart()).toBe(false);
  });

  it('(4) NEGATIVE server first, then hydrate (the order a persisted query cache gives): the server verdict stands', () => {
    adoptUser('u1', { ...SERVER, tips_supported: false, tips_mode: 'on' } as never);
    window.localStorage.setItem('cc:tips:u1', JSON.stringify({ enabled: true, seen: {}, rowUntil: null, todayVisits: 0, pending: null, supported: true, mode: 'on' }));
    hydrateTips('u1');
    expect(st().supported).toBe(false);
    expect(guidesMayAutoStart()).toBe(false);
  });

  it('(5) a pending write (guide finished offline, tab reopened offline) is restored and the guide does not replay', () => {
    window.localStorage.setItem(
      'cc:tips:u1',
      JSON.stringify({ enabled: true, seen: { today: 'done', menu_bar: 'done' }, rowUntil: null, todayVisits: 1, pending: { seen: { today: 'done', menu_bar: 'done' } }, supported: true, mode: 'on' })
    );
    adoptUser('u1', null);
    expect(st().pending).toEqual({ seen: { today: 'done', menu_bar: 'done' } });
    expect(st().seen).toMatchObject({ today: 'done', menu_bar: 'done' });
    // The server read lands but does not know yet: the pending write is laid over it.
    adoptUser('u1', SERVER as never);
    expect(st().seen).toMatchObject({ today: 'done', menu_bar: 'done' });
  });

  it('(9) the mode is persisted: `ask` cannot auto-start before /users/me lands; a stale `ask` after the person answered is ignored', () => {
    window.localStorage.setItem('cc:tips:u1', JSON.stringify({ enabled: true, seen: {}, rowUntil: null, todayVisits: 0, pending: null, supported: true, mode: 'ask' }));
    adoptUser('u1', null);
    expect(st().mode).toBe('ask');
    expect(guidesMayAutoStart()).toBe(false);
    // Answered locally, then a stale read still says ask: the answer stands for the session.
    window.localStorage.setItem('cc:tips:u1', JSON.stringify({ enabled: true, seen: {}, rowUntil: null, todayVisits: 0, pending: null, supported: true, mode: 'ask', answered: true }));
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
    beginGuide('form_medication', tips());
    interruptGuide('navigation');
    expect(Analytics.tipGuideInterrupted).toHaveBeenLastCalledWith({ guide: 'form_medication', atIndex: 1, reason: 'navigation' });
    beginGuide('form_medication', tips().slice(0, 1));
    interruptGuide('blocker');
    expect(Analytics.tipGuideInterrupted).toHaveBeenLastCalledWith({ guide: 'form_medication', atIndex: 1, reason: 'blocker' });
    beginGuide('form_medication', tips().slice(0, 1));
    dropCurrentTip('timeout');
    expect(Analytics.tipGuideInterrupted).toHaveBeenLastCalledWith({ guide: 'form_medication', atIndex: 1, reason: 'timeout' });
    // (A guide abandoned by timeout is not re-offered in this session, so the next reason uses another guide.)
    beginGuide('form_appointment', [...GUIDES.form_appointment.tips].slice(0, 1));
    dropCurrentTip('target_lost');
    expect(Analytics.tipGuideInterrupted).toHaveBeenLastCalledWith({ guide: 'form_appointment', atIndex: 1, reason: 'target_lost' });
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
    ['acted', () => finishGuide('acted'), false],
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

describe('second review: acted, restart loops, stacked waits, old caches, skipped accounts', () => {
  beforeEach(() => adoptUser('u1', SERVER as never));
  const today = () => [...GUIDES.today.tips];

  it('(1) acting on the highlighted control of a PAGE tip records `today` only; on a NAVIGATION tip it records both', () => {
    beginGuide('today', today());
    finishGuide('acted'); // index 0 = the first page tip
    expect(st().seen).toEqual({ today: 'done' });
    __resetTipsStoreForTests();
    adoptUser('u1', SERVER as never);
    beginGuide('today', today());
    const navIndex = GUIDES.today.tips.findIndex((t) => t.id.startsWith('tab_'));
    for (let i = 0; i < navIndex; i += 1) nextTip();
    finishGuide('acted');
    expect(st().seen).toMatchObject({ today: 'done', menu_bar: 'done' });
  });

  it('(2) a guide that ended by timeout or target_lost is not offered again in this session (no restart loop)', () => {
    beginGuide('form_medication', GUIDES.form_medication.tips.slice(0, 1));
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
    window.localStorage.setItem('cc:tips:u1', JSON.stringify({ enabled: true, seen: {}, rowUntil: null, todayVisits: 3, pending: null }));
    adoptUser('u1', null);
    expect(st().supported).toBe(false);
    expect(guidesMayAutoStart()).toBe(false);
    adoptUser('u1', { ...SERVER, tips_mode: 'on' } as never);
    expect(st().supported).toBe(true);
    expect(guidesMayAutoStart()).toBe(true);
  });
});
