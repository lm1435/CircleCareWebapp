import { create } from 'zustand';
import { patchTips, type TipsMode, type TipsPatch, type TipsSeenMap, type TipsState } from '@/api/tips';
import type { User } from '@/api/users';
import { Analytics } from '@/lib/analytics';
import { setTipsEnabledGetter } from '@/lib/tipsFlag';
import { isRetryableTransportFailure } from '@/lib/writeRetryQueue';
import { isGuideId, isNavTip, nextUpKindOf, type GuideId, type TipDef } from './guides';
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
  /** A tip was left out only because its availability was still unresolved at plan time: do not record `menu_bar`. */
  deferNav?: boolean;
  /** One number per started guide run: events are announced once per run (never for a tip that is not drawn). */
  runId: number;
}

interface Cached {
  enabled: boolean;
  seen: TipsSeenMap;
  rowUntil: string | null;
  todayVisits: number;
  pending: TipsPatch | null;
  /** The person answered "Want tips as you go?" (or used the switch). Local only, no backend field. */
  answered?: boolean;
  rowShown?: boolean;
  noteDismissed?: boolean;
  /** Last known server verdicts, so a reload never shows what the server turned off nor starts a guide in `ask` mode. */
  supported?: boolean;
  mode?: TipsMode | null;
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
  /** `tips_note_until`: the moved-to-Settings note runs from `rowUntil` to this instant (server-driven). */
  noteUntil: string | null;
  /** The Today row (switch or question) was shown in this browser: the note is only for those who saw it. Local. */
  rowShown: boolean;
  /** "Got it" on the note: gone for good for this person in this browser. Local. */
  noteDismissed: boolean;
  /** A server read (account or PATCH) has landed in this page session: local hydration may never override it. */
  serverSeen: boolean;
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
  noteUntil: null,
  rowShown: false,
  noteDismissed: false,
  serverSeen: false,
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
    rowShown: s.rowShown,
    noteDismissed: s.noteDismissed,
    supported: s.supported,
    mode: s.mode,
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
      // The server's word wins: once an account read landed, nothing from the local copy may change what it said
      // (the kill switch above all). Before it, the cache only fills what is unknown, and its verdicts carry over.
      ...(cur.supported || cur.serverSeen
        ? {}
        : {
            // A cache from an older build has no `supported` / `mode` yet: it starts nothing (and shows nothing) until
            // the server has answered in this session.
            supported: typeof c.enabled === 'boolean' && c.supported === true && 'mode' in c,
            enabled: c.enabled === true,
            seen: mergeSeen(c.seen, undefined),
            rowUntil: typeof c.rowUntil === 'string' ? c.rowUntil : null,
            mode: c.mode === 'ask' || c.mode === 'on' || c.mode === 'off' ? c.mode : null,
          }),
      answered: cur.answered || c.answered === true,
      rowShown: cur.rowShown || c.rowShown === true,
      noteDismissed: cur.noteDismissed || c.noteDismissed === true,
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

/** Close the active guide without marking it. The scroll is NOT restored (only Done and Skip put it back). */
function endActiveUnmarked(): void {
  set({ active: null });
  forgetScroll();
}

/** Called with every `GET /users/me` payload. A payload without `tips_enabled` is an old backend (or another read). */
export function adoptUser(
  userId: string | null,
  user:
    | Pick<User, 'tips_enabled' | 'tips_seen' | 'tips_row_until' | 'tips_mode' | 'tips_supported' | 'tips_note_until'>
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
    serverSeen: true,
    supported: extra.supported,
    // `off` for this account: the switch reads off everywhere (the backend's effective mode wins).
    enabled: extra.mode === 'off' ? false : view.enabled,
    seen: view.seen,
    rowUntil: typeof user.tips_row_until === 'string' ? user.tips_row_until : null,
    mode: extra.mode,
    noteUntil: typeof user.tips_note_until === 'string' ? user.tips_note_until : null,
  });
  // Emergency kill (tips_supported false): hide everything and end an open guide, unmarked.
  if (!extra.supported && get().active) endActiveUnmarked();
  // The flag flipped off (another device): any guide in flight closes, unmarked. A mode flip alone never yanks one.
  else if (!view.enabled && extra.mode !== 'off' && get().active) endActiveUnmarked();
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
      ...(res.tips_note_until !== undefined ? { noteUntil: res.tips_note_until } : {}),
    });
    if (hasExtras && !extra.supported && get().active) endActiveUnmarked();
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

/** Guides that ended by `timeout` / `target_lost` in this page session: never offered again until a reload (no restart loop). */
const abandoned = new Set<GuideId>();

export function beginGuide(guide: GuideId, steps: TipDef[], opts: { deferNav?: boolean } = {}): void {
  if (steps.length === 0 || get().active || abandoned.has(guide)) return;
  if (!get().supported) return;
  recordScroll(steps.map((tip) => findTipTarget(tip.target)));
  runCounter += 1;
  set({ active: { guide, steps, index: 0, runId: runCounter, ...(opts.deferNav ? { deferNav: true } : {}) } });
}

let runCounter = 0;
let startedRun = -1;
const announcedTips = new Set<string>();

/**
 * Called by the overlay when a tip is actually DRAWN. `tip_guide_started` fires with the first drawn tip of a run and
 * `tip_shown` once per tip per run (a Back revisit does not repeat it); a tip that is never drawn is never announced.
 */
export function announceTip(): void {
  const a = get().active;
  if (!a) return;
  if (startedRun !== a.runId) {
    startedRun = a.runId;
    announcedTips.clear();
    Analytics.tipGuideStarted({
      guide: a.guide,
      tipsMode: get().mode,
      ...(a.guide === 'today' ? { includesMenuBar: a.steps.some(isNavTip), nextUpKind: nextUpKindOf(a.steps) } : {}),
    });
  }
  const step = a.steps[a.index];
  const key = `${a.runId}:${step?.id}`;
  if (!step || announcedTips.has(key)) return;
  announcedTips.add(key);
  shownEvent(a.guide, a.steps, a.index);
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
}

/** The card's Back: the previous tip that is actually in the list (dropped ones are gone). Records nothing; no `tip_shown`. */
export function prevTip(): void {
  const a = get().active;
  if (!a || a.index <= 0) return;
  Analytics.tipBack({ guide: a.guide, fromIndex: a.index + 1 });
  set({ active: { ...a, index: a.index - 1 } });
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
  const mark = outcome === 'skipped' ? 'skipped' : 'done';
  // Today's guide is also the navigation guide now: finishing or skipping it records BOTH ids.
  // A navigation tip that was dropped only because it was unresolved is not "seen": menu_bar stays unrecorded so the short
  // navigation guide offers it on a later landing.
  // Acting on the highlighted control of a PAGE tip records `today` only: the navigation was not seen (the short guide
  // follows on the next landing). On a navigation tip it records both.
  const actedOnPageTip = outcome === 'acted' && !isNavTip(a.steps[a.index] ?? { id: '' });
  const seenPatch: TipsSeenMap =
    a.guide === 'today'
      ? a.deferNav || actedOnPageTip
        ? { today: mark }
        : { today: mark, menu_bar: mark }
      : a.guide === 'menu_bar' && a.deferNav
        ? {}
        : { [a.guide]: mark };
  if (Object.keys(seenPatch).length > 0) write({ seen: seenPatch });
}

/**
 * The tip being shown cannot be shown honestly (its control is covered or could not be brought into a clear area):
 * it is dropped and the count adjusts; with none left the guide closes WITHOUT being marked.
 */
export function dropCurrentTip(reason: 'timeout' | 'target_lost' = 'timeout'): void {
  const a = get().active;
  if (!a) return;
  const steps = a.steps.filter((_, i) => i !== a.index);
  if (steps.length === 0) {
    Analytics.tipGuideInterrupted({ guide: a.guide, atIndex: a.index + 1, reason });
    abandoned.add(a.guide);
    set({ active: null });
    forgetScroll();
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
}

/**
 * The current tip timed out: drop it AND every later tip whose target cannot be found right now, in one pass, so
 * unreachable tips never stack their waits (no 2.5 s of blank veil per tip). Findable later tips stay.
 */
export function dropUnfindableFrom(reason: 'timeout' | 'target_lost' = 'timeout'): void {
  const a = get().active;
  if (!a) return;
  const steps = a.steps.filter((tip, i) => i < a.index || (i > a.index && findTipTarget(tip.target) !== null));
  if (steps.length === a.steps.length - 1) {
    dropCurrentTip(reason); // only the current one: the usual path (events, rules)
    return;
  }
  if (steps.length === 0) {
    dropCurrentTip(reason);
    return;
  }
  // Several went at once: one update, then the usual end rules.
  if (a.index >= steps.length) {
    set({ active: { ...a, steps, index: steps.length - 1 } });
    finishGuide('done');
    return;
  }
  set({ active: { ...a, steps, index: a.index } });
}

/** The guide closes WITHOUT being marked (navigation, a dialog on top, the form changed, tips off). */
export function interruptGuide(reason: 'navigation' | 'blocker' = 'blocker'): void {
  const a = get().active;
  if (!a) return;
  Analytics.tipGuideInterrupted({ guide: a.guide, atIndex: a.index + 1, reason });
  endActiveUnmarked();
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
/** The Today row (switch or question) was drawn: remember it, so the note can follow later. */
export function markTipsRowShown(): void {
  if (get().rowShown) return;
  set({ rowShown: true });
  persist();
}

/** "Got it" on the moved-to-Settings note. */
export function dismissTipsNote(): void {
  set({ noteDismissed: true });
  persist();
}

/**
 * The note that replaces the row once it ends: `tips_row_until <= now < tips_note_until`, only for someone who saw the
 * row (or the question) in this browser, not dismissed, tips supported. Pure on the two server timestamps.
 */
export function tipsNoteVisible(p: {
  supported: boolean;
  rowUntil: string | null;
  noteUntil: string | null;
  rowShown: boolean;
  noteDismissed: boolean;
  now: number;
}): boolean {
  if (!p.supported || !p.rowShown || p.noteDismissed || !p.rowUntil || !p.noteUntil) return false;
  const from = Date.parse(p.rowUntil);
  const to = Date.parse(p.noteUntil);
  return Number.isFinite(from) && Number.isFinite(to) && from <= p.now && p.now < to;
}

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
  abandoned.clear();
  clearTimers();
  inflight = false;
  refetchHook = null;
  set({ ...INITIAL });
}
