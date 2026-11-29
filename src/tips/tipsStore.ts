import { create } from 'zustand';
import { patchTips, type TipsMode, type TipsPatch, type TipsSeenMap, type TipsState } from '@/api/tips';
import type { User } from '@/api/users';
import { Analytics } from '@/lib/analytics';
import { setTipsEnabledGetter } from '@/lib/tipsFlag';
import { isRetryableTransportFailure } from '@/lib/writeRetryQueue';
import { isGuideId, type GuideId, type TipDef } from './guides';
import { findTipTarget } from './targets';
import { forgetScroll, recordScroll, restoreScroll } from './scrollRestore';

/**
 * TIPS STATE (web twin of mobile/src/tips/tipsStore.ts): the Tips switch, per-guide progress and the active guide.
 *
 * SOURCE OF TRUTH is the account (`GET /users/me` -> tips_enabled / tips_seen / tips_row_until). A backend that
 * predates tips omits `tips_enabled`: `supported` stays false and tips are OFF (no Tips row, no Settings switch).
 * This store keeps its OWN copy, because only that endpoint carries the fields: another profile response that
 * lacks them (`adoptUser` ignores it) can never wipe the state.
 *
 * WRITES (owner rule: every write retries): a change applies here at once, is merged into ONE pending patch,
 * cached per person in localStorage and sent with `PATCH /users/me/tips`. The api client already resends a
 * no-answer failure; if those fail the patch STAYS pending and is retried on a 5/15/45/120 s ladder, on the next
 * change, when the tab becomes visible again and on the next account read. A refusal (4xx other than 429/408)
 * drops the patch and re-reads the account. `done` wins over `skipped` everywhere (two devices merge by guide).
 *
 * E2E HOOK (no spec edits needed; see the report): `localStorage['cc:tips:force'] = 'off'` makes tips off on
 * this browser whatever the account says (a spec adds it with `context.addInitScript`). A spec that WANTS tips
 * removes that key and, on the test account, sends `PATCH /api/users/me/tips {enabled:true, reset_skipped:true}`.
 */

export interface ActiveGuide {
  guide: GuideId;
  steps: TipDef[];
  /** 0-based position in `steps`. */
  index: number;
}

interface Cached {
  enabled: boolean;
  seen: TipsSeenMap;
  rowUntil: string | null;
  todayVisits: number;
  pending: TipsPatch | null;
  /** The person answered "Want tips as you go?" (or used the switch). Local only, no backend field. */
  answered?: boolean;
}

export interface TipsStoreState {
  userId: string | null;
  /** The backend sent `tips_enabled` (old backends do not): without it tips are off and the switches are hidden. */
  supported: boolean;
  enabled: boolean;
  seen: TipsSeenMap;
  rowUntil: string | null;
  todayVisits: number;
  pending: TipsPatch | null;
  /** `tips_mode` from the backend; null = an older backend (legacy logic: on when the switch is on). */
  mode: TipsMode | null;
  /** The offer question has been answered on this account (local). */
  answered: boolean;
  active: ActiveGuide | null;
  /** A guide ended in THIS page session: the next guide waits for a later one. */
  guideEndedThisSession: boolean;
  /** A guide ran during this Today visit (the menu-bar guide never follows it straight away). */
  guideShownThisVisit: boolean;
}

const INITIAL: TipsStoreState = {
  userId: null,
  supported: false,
  enabled: false,
  seen: {},
  rowUntil: null,
  todayVisits: 0,
  pending: null,
  mode: null,
  answered: false,
  active: null,
  guideEndedThisSession: false,
  guideShownThisVisit: false,
};

export const useTipsStore = create<TipsStoreState>(() => ({ ...INITIAL }));

const get = () => useTipsStore.getState();
const set = (p: Partial<TipsStoreState>) => useTipsStore.setState(p);

export const FORCE_KEY = 'cc:tips:force';

/** The e2e / support override: 'off' turns tips off on this browser. Read live; every touch wrapped. */
export function tipsForcedOff(): boolean {
  try {
    return window.localStorage.getItem(FORCE_KEY) === 'off';
  } catch {
    return false;
  }
}

/** The account's resolved flag as analytics reports it: false when unsupported or forced off. */
export function tipsEffectivelyEnabled(): boolean {
  const s = get();
  return s.supported && s.enabled && !tipsForcedOff();
}
setTipsEnabledGetter(tipsEffectivelyEnabled);

// ── merging ──────────────────────────────────────────────────────────────────

/** done beats skipped; unknown guide ids and values are dropped. */
export function mergeSeen(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined
): TipsSeenMap {
  const out: TipsSeenMap = {};
  for (const src of [a, b]) {
    for (const [k, v] of Object.entries(src ?? {})) {
      if (!isGuideId(k) || (v !== 'done' && v !== 'skipped')) continue;
      if (out[k] === 'done') continue;
      out[k] = v;
    }
  }
  return out;
}

function dropSkipped(seen: TipsSeenMap): TipsSeenMap {
  const out: TipsSeenMap = {};
  for (const [k, v] of Object.entries(seen)) if (v === 'done') out[k] = v;
  return out;
}

/** What the server state looks like once the pending patch is laid over it (the optimistic view). */
export function applyPending(
  server: { enabled: boolean; seen: TipsSeenMap },
  pending: TipsPatch | null
): { enabled: boolean; seen: TipsSeenMap } {
  if (!pending) return server;
  const base = pending.reset_skipped ? dropSkipped(server.seen) : server.seen;
  return { enabled: pending.enabled ?? server.enabled, seen: mergeSeen(base, pending.seen) };
}

function mergePending(prev: TipsPatch | null, next: TipsPatch): TipsPatch {
  const out: TipsPatch = { ...(prev ?? {}) };
  if (next.enabled !== undefined) out.enabled = next.enabled;
  if (next.reset_skipped) {
    out.reset_skipped = true;
    if (out.seen) out.seen = dropSkipped(out.seen);
  }
  if (next.seen) out.seen = mergeSeen(out.seen, next.seen);
  return out;
}

// ── persistence (localStorage, per person) ───────────────────────────────────

function cacheKey(userId: string): string {
  return `cc:tips:${userId}`;
}

function persist(): void {
  const s = get();
  if (!s.userId) return;
  const value: Cached = {
    enabled: s.enabled,
    seen: s.seen,
    rowUntil: s.rowUntil,
    todayVisits: s.todayVisits,
    pending: s.pending,
    answered: s.answered,
  };
  try {
    window.localStorage.setItem(cacheKey(s.userId), JSON.stringify(value));
  } catch {
    // Storage unavailable: the state lives for this page view; the server copy is the truth.
  }
}

/** Restore this person's cached state (offline load, visit counter, a pending write). Never overrides the server's. */
export function hydrateTips(userId: string): void {
  try {
    const raw = window.localStorage.getItem(cacheKey(userId));
    if (!raw || get().userId !== userId) return;
    const c = JSON.parse(raw) as Partial<Cached>;
    const cur = get();
    set({
      todayVisits:
        typeof c.todayVisits === 'number' && c.todayVisits > cur.todayVisits ? c.todayVisits : cur.todayVisits,
      ...(cur.supported
        ? {}
        : {
            supported: typeof c.enabled === 'boolean',
            enabled: c.enabled === true,
            seen: mergeSeen(c.seen, undefined),
            rowUntil: typeof c.rowUntil === 'string' ? c.rowUntil : null,
          }),
      answered: cur.answered || c.answered === true,
      pending: cur.pending ?? (c.pending && typeof c.pending === 'object' ? (c.pending as TipsPatch) : null),
    });
    if (get().pending) scheduleFlush(0);
  } catch {
    // A missing or corrupt cache only costs the offline restore.
  }
}

// ── account adoption ─────────────────────────────────────────────────────────

/** The optional newer fields. Absent = an older backend: supported (tips_enabled was a boolean), no mode. */
function serverExtras(src: {
  tips_mode?: unknown;
  tips_supported?: unknown;
}): { supported: boolean; mode: TipsMode | null } {
  const mode = src.tips_mode === 'ask' || src.tips_mode === 'on' || src.tips_mode === 'off' ? src.tips_mode : null;
  return { supported: src.tips_supported !== false, mode };
}

/** Close the active guide without marking it; `restore` puts the scroll back (false when the screen is going away). */
function endActiveUnmarked(restore: boolean): void {
  set({ active: null });
  if (restore) restoreScroll();
  else forgetScroll();
}

/** Called with every `GET /users/me` payload. A payload without `tips_enabled` is an old backend (or another read). */
export function adoptUser(
  userId: string | null,
  user:
    | Pick<User, 'tips_enabled' | 'tips_seen' | 'tips_row_until' | 'tips_mode' | 'tips_supported'>
    | null
    | undefined
): void {
  const cur = get();
  if (cur.userId !== userId) {
    // Another person (or sign-out): nothing of the last one survives in memory.
    clearTimers();
    set({ ...INITIAL, userId });
    if (userId) hydrateTips(userId);
  }
  if (!userId || !user) return;
  if (typeof user.tips_enabled !== 'boolean') return; // old backend, or a read that does not carry tips
  const server = {
    enabled: user.tips_enabled,
    seen: mergeSeen(user.tips_seen as Record<string, unknown> | undefined, undefined),
  };
  const view = applyPending(server, get().pending);
  const extra = serverExtras(user);
  set({
    supported: extra.supported,
    // `off` for this account: the switch reads off everywhere (the backend's effective mode wins).
    enabled: extra.mode === 'off' ? false : view.enabled,
    seen: view.seen,
    rowUntil: typeof user.tips_row_until === 'string' ? user.tips_row_until : null,
    mode: extra.mode,
  });
  // Emergency kill (tips_supported false): hide everything and end an open guide, unmarked.
  if (!extra.supported && get().active) endActiveUnmarked(false);
  // The flag flipped off (another device): any guide in flight closes, unmarked. A mode flip alone never yanks one.
  else if (!view.enabled && extra.mode !== 'off' && get().active) endActiveUnmarked(true);
  persist();
  if (get().pending) scheduleFlush(0);
}

// ── write-through ────────────────────────────────────────────────────────────

export const TIPS_RETRY_LADDER_MS = [5000, 15000, 45000, 120000] as const;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let inflight = false;
let ladderIdx = 0;
let refetchHook: (() => void) | null = null;

/** Wired by the provider: re-read the account after a refused patch. */
export function setTipsRefetch(fn: (() => void) | null): void {
  refetchHook = fn;
}

function clearTimers(): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  ladderIdx = 0;
}

function scheduleFlush(ms: number): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushTips();
  }, ms);
}

/** Send the pending patch now (tab visible again, retry ladder, next change). */
export async function flushTips(): Promise<void> {
  const snapshot = get().pending;
  const userId = get().userId;
  if (!snapshot || !userId || inflight) return;
  inflight = true;
  try {
    const res: TipsState = await patchTips(snapshot);
    if (get().userId !== userId) return;
    ladderIdx = 0;
    if (get().pending === snapshot) set({ pending: null });
    const server = {
      enabled: res.tips_enabled,
      seen: mergeSeen(res.tips_seen as Record<string, unknown>, undefined),
    };
    const view = applyPending(server, get().pending);
    const extra = serverExtras(res);
    // A PATCH response from an older backend carries none of the newer fields: keep what the account read said.
    const hasExtras = res.tips_mode !== undefined || res.tips_supported !== undefined;
    set({
      supported: hasExtras ? extra.supported : true,
      enabled: view.enabled,
      seen: view.seen,
      rowUntil: res.tips_row_until ?? get().rowUntil,
      ...(hasExtras ? { mode: extra.mode } : {}),
    });
    if (hasExtras && !extra.supported && get().active) endActiveUnmarked(false);
    persist();
    if (get().pending) scheduleFlush(0);
  } catch (error) {
    if (get().userId !== userId) return;
    const status = (error as { response?: { status?: number } })?.response?.status;
    const refused =
      typeof status === 'number' && status >= 400 && status < 500 && status !== 429 && status !== 408;
    if (refused) {
      // A refusal is never resent: drop it and re-read the account (it is the truth).
      if (get().pending === snapshot) set({ pending: null });
      persist();
      refetchHook?.();
    } else if (
      status === 429 ||
      status === 408 ||
      status === undefined ||
      isRetryableTransportFailure(error) ||
      (typeof status === 'number' && status >= 500)
    ) {
      const delay = TIPS_RETRY_LADDER_MS[Math.min(ladderIdx, TIPS_RETRY_LADDER_MS.length - 1)];
      ladderIdx += 1;
      scheduleFlush(delay);
    }
  } finally {
    inflight = false;
  }
}

function write(patch: TipsPatch): void {
  const cur = get();
  if (!cur.userId) return;
  const pending = mergePending(cur.pending, patch);
  const view = applyPending({ enabled: cur.enabled, seen: cur.seen }, patch);
  set({ pending, enabled: view.enabled, seen: view.seen });
  persist();
  scheduleFlush(0);
}

// ── actions ──────────────────────────────────────────────────────────────────

/** The Tips switch. ON replays skipped guides (reset_skipped); OFF closes any open guide, unmarked. */
export function setTipsEnabled(enabled: boolean, surface: 'today' | 'settings'): void {
  if (!get().supported) return;
  Analytics.tipsToggled({ enabled, surface });
  set({ answered: true });
  if (enabled) write({ enabled: true, reset_skipped: true });
  else {
    set({ active: null });
    forgetScroll();
    write({ enabled: false });
  }
}

/** Count one settled Today visit (persisted per person; sequencing reads it). */
export function countTodayVisit(): void {
  set({ todayVisits: get().todayVisits + 1, guideShownThisVisit: false });
  persist();
}

export function resetVisitFlag(): void {
  set({ guideShownThisVisit: false });
}

export function beginGuide(guide: GuideId, steps: TipDef[]): void {
  if (steps.length === 0 || get().active) return;
  if (!get().supported) return;
  Analytics.tipGuideStarted({ guide, tipsMode: get().mode });
  recordScroll(steps.map((tip) => findTipTarget(tip.target)));
  set({ active: { guide, steps, index: 0 } });
  shownEvent(guide, steps, 0);
}

function shownEvent(guide: GuideId, steps: TipDef[], index: number): void {
  Analytics.tipShown({
    guide,
    index: index + 1,
    ...(steps[index]?.reminders
      ? {
          remindersState:
            findTipTarget(steps[index].target)?.getAttribute('data-tip-state') === 'no_time'
              ? ('no_time' as const)
              : ('n_a' as const),
        }
      : {}),
  });
}

/** The card's Next. On the last tip it finishes the guide as done. */
export function nextTip(): void {
  const a = get().active;
  if (!a) return;
  if (a.index >= a.steps.length - 1) {
    finishGuide('done');
    return;
  }
  set({ active: { ...a, index: a.index + 1 } });
  shownEvent(a.guide, a.steps, a.index + 1);
}

/** End the active guide for good. done / acted mark it done; skipped marks it skipped. */
export function finishGuide(outcome: 'done' | 'skipped' | 'acted'): void {
  const a = get().active;
  if (!a) return;
  Analytics.tipGuideFinished({
    guide: a.guide,
    outcome,
    lastIndex: a.index + 1,
    tipCount: a.steps.length,
  });
  set({ active: null, guideEndedThisSession: true, guideShownThisVisit: true });
  // Back to where they were, unless they used the lifted control (then they are where they chose to be).
  if (outcome === 'acted') forgetScroll();
  else restoreScroll();
  write({ seen: { [a.guide]: outcome === 'skipped' ? 'skipped' : 'done' } });
}

/**
 * The tip being shown cannot be shown honestly (its control is covered or could not be brought into a clear area):
 * it is dropped and the count adjusts; with none left the guide closes WITHOUT being marked.
 */
export function dropCurrentTip(): void {
  const a = get().active;
  if (!a) return;
  const steps = a.steps.filter((_, i) => i !== a.index);
  if (steps.length === 0) {
    set({ active: null });
    restoreScroll();
    return;
  }
  // The same position now holds the next tip; past the end, the last one is shown.
  if (a.index >= steps.length) {
    // The dropped tip was the last: the guide is over (done), not stuck on the previous tip.
    set({ active: { ...a, steps, index: steps.length - 1 } });
    finishGuide('done');
    return;
  }
  set({ active: { ...a, steps, index: a.index } });
  shownEvent(a.guide, steps, a.index);
}

/** The guide closes WITHOUT being marked (navigation, a dialog on top, the form changed, tips off). */
export function interruptGuide(opts: { restore?: boolean } = {}): void {
  if (get().active) endActiveUnmarked(opts.restore !== false);
}

// ── modes and the offer ──────────────────────────────────────────────────────

/**
 * May a guide START by itself right now? Needs support and the switch on; then by mode: `on` always; `ask` only once
 * the person said "Show me" (an unanswered question starts nothing); `off` never; an older backend (no mode) keeps
 * the legacy rule (on when the switch is on).
 */
export function guidesMayAutoStart(): boolean {
  const s = get();
  if (!s.supported || !s.enabled || tipsForcedOff()) return false;
  if (s.mode === 'off') return false;
  if (s.mode === 'ask') return s.answered;
  return true;
}

/** Should the "Want tips as you go?" question be offered (any surface)? ask mode, not yet answered, tips supported. */
export function tipsOfferDue(): boolean {
  const s = get();
  return s.supported && s.mode === 'ask' && !s.answered && !tipsForcedOff();
}

/** "Show me" turns tips on (replaying skipped guides); "No thanks" turns them off. Either way the question is done. */
export function answerTipsOffer(answer: 'show' | 'no_thanks', surface: 'first_run' | 'today'): void {
  if (!get().supported) return;
  Analytics.tipsOfferAnswered({ surface, answer, tipsMode: get().mode });
  set({ answered: true });
  if (answer === 'show') write({ enabled: true, reset_skipped: true });
  else write({ enabled: false });
}

export function __resetTipsStoreForTests(): void {
  clearTimers();
  inflight = false;
  refetchHook = null;
  set({ ...INITIAL });
}
