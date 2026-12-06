import { create } from 'zustand';
import { patchTips, type TipsMode, type TipsPatch, type TipsSeenMap, type TipsState } from '@/api/tips';
import type { User } from '@/api/users';
import { Analytics } from '@/lib/analytics';
import { setTipsEnabledGetter } from '@/lib/tipsFlag';
import { isRetryableTransportFailure } from '@/lib/writeRetryQueue';
import { isSeenKey, nextUpKindOf, type GuideId, type TipDef } from './guides';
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
 * PERIOD MODEL (owner 2026-11-29, docs/plans/tips-whole-picture.md "FINAL DECISIONS"): tips are a 14-day learning mode.
 * The server decides: `tips_mode` ask | on | off (off also when the period ended), `tips_row_until` (period end in `on`,
 * offer end in `ask`), `tips_offer_open` (the question may show), `tips_note_until` (the "Tips are off" note after a period
 * ended by itself). A guide starts by itself only when tips are on AND that guide has no `seen` entry; everything else is
 * "Replay page tips". Turning tips on never resets skipped guides (`reset_skipped` is no longer sent).
 *
 * ROLLBACK RULE (the server omits the newer fields; one rule, never a crash): the offer is closed (no question on Overview; the
 * first-run form still asks in `ask` mode), there is no note, Replay follows `mode === 'on'` and `tips_supported`, and
 * `offer_shown` is not sent.
 *
 * E2E HOOK (no spec edits needed; see the report): `localStorage['cc:tips:force'] = 'off'` makes tips off on
 * this browser whatever the account says (a spec adds it with `context.addInitScript`). A spec that WANTS tips
 * removes that key and, on the test account, sends `PATCH /api/users/me/tips {enabled:true}`.
 */

export interface ActiveGuide {
  guide: GuideId;
  steps: TipDef[];
  /** 0-based position in `steps`. */
  index: number;
  /** One number per started guide run: events are announced once per run (never for a tip that is not drawn). */
  runId: number;
  /** Started by "Replay page tips" (not by the screen settling). */
  replay?: boolean;
}

interface Cached {
  enabled: boolean;
  seen: TipsSeenMap;
  pending: TipsPatch | null;
  /** The person answered "Want tips as you go?" (or used the switch). Local only, no backend field. */
  answered?: boolean;
  /** The `tips_note_until` value of the note the person closed with "Got it" (a later period's note is a new one). */
  noteDismissedFor?: string | null;
  offerOpen?: boolean | null;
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
  pending: TipsPatch | null;
  /** `tips_mode` from the backend; null = the server sent none (rollback: on when the switch is on). */
  mode: TipsMode | null;
  /** The offer question has been answered on this account (local). */
  answered: boolean;
  /** `tips_note_until`: the note after a period that ended by itself runs until this instant (server-driven). */
  noteUntil: string | null;
  /** "Got it" on the note: that note (its `tips_note_until`) is gone for this person in this browser. Local. */
  noteDismissedFor: string | null;
  /** `tips_offer_open`: the question may show. null = the server did not send the field. */
  offerOpen: boolean | null;
  /** `offer_shown` was sent for this account in this page session (the server stamps it once anyway). */
  offerShownSent: boolean;
  active: ActiveGuide | null;
}

const INITIAL: TipsStoreState = {
  userId: null,
  supported: false,
  enabled: false,
  seen: {},
  pending: null,
  mode: null,
  answered: false,
  noteUntil: null,
  noteDismissedFor: null,
  offerOpen: null,
  offerShownSent: false,
  active: null,
};

export const useTipsStore = create<TipsStoreState>(() => ({ ...INITIAL }));

const get = () => useTipsStore.getState();
const set = (p: Partial<TipsStoreState>) => useTipsStore.setState(p);

const FORCE_KEY = 'cc:tips:force';

/** The e2e / support override: 'off' turns tips off on this browser. Read live; every touch wrapped. */
export function tipsForcedOff(): boolean {
  try {
    return window.localStorage.getItem(FORCE_KEY) === 'off';
  } catch {
    return false;
  }
}

/** The account's resolved flag as analytics reports it: false when unsupported or forced off. */
function tipsEffectivelyEnabled(): boolean {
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
      if (!isSeenKey(k) || (v !== 'done' && v !== 'skipped')) continue;
      if (out[k] === 'done') continue;
      out[k] = v;
    }
  }
  return out;
}

/** What the server state looks like once the pending patch is laid over it (the optimistic view). */
function applyPending(
  server: { enabled: boolean; seen: TipsSeenMap },
  pending: TipsPatch | null
): { enabled: boolean; seen: TipsSeenMap } {
  if (!pending) return server;
  return { enabled: pending.enabled ?? server.enabled, seen: mergeSeen(server.seen, pending.seen) };
}

function mergePending(prev: TipsPatch | null, next: TipsPatch): TipsPatch {
  const out: TipsPatch = { ...(prev ?? {}) };
  if (next.enabled !== undefined) out.enabled = next.enabled;
  if (next.offer_shown) out.offer_shown = true;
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
    pending: s.pending,
    answered: s.answered,
    noteDismissedFor: s.noteDismissedFor,
    offerOpen: s.offerOpen,
    supported: s.supported,
    mode: s.mode,
  };
  try {
    window.localStorage.setItem(cacheKey(s.userId), JSON.stringify(value));
  } catch {
    // Storage unavailable: the state lives for this page view; the server copy is the truth.
  }
}

/** Restore this person's cached state (offline load, a pending write) when the account changes. The server read that follows overrides it. */
function hydrateTips(userId: string): void {
  const key = cacheKey(userId);
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw || get().userId !== userId) return;
    const c = JSON.parse(raw) as Partial<Cached> & { pending?: Record<string, unknown> | null };
    // Anything unreadable or shaped by an older build is thrown away, never migrated.
    const valid =
      typeof c.enabled === 'boolean' &&
      typeof c.supported === 'boolean' &&
      (c.mode === 'ask' || c.mode === 'on' || c.mode === 'off') &&
      !!c.seen &&
      typeof c.seen === 'object' &&
      (c.pending == null || (typeof c.pending === 'object' && !('reset_skipped' in c.pending)));
    if (!valid) {
      window.localStorage.removeItem(key);
      return;
    }
    set({
      supported: c.supported === true,
      enabled: c.enabled === true,
      seen: mergeSeen(c.seen, undefined),
      mode: c.mode,
      offerOpen: typeof c.offerOpen === 'boolean' ? c.offerOpen : null,
      answered: c.answered === true,
      noteDismissedFor: typeof c.noteDismissedFor === 'string' ? c.noteDismissedFor : null,
      pending: (c.pending as TipsPatch | null | undefined) ?? null,
    });
    if (get().pending) scheduleFlush(0);
  } catch {
    // Unreadable: drop it.
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* storage unavailable */
    }
  }
}

// ── account adoption ─────────────────────────────────────────────────────────

/** The optional newer fields. Absent = supported (tips_enabled was a boolean), no mode, offer field not sent. */
function serverExtras(src: {
  tips_mode?: unknown;
  tips_supported?: unknown;
  tips_offer_open?: unknown;
}): { supported: boolean; mode: TipsMode | null; offerOpen: boolean | null } {
  const mode = src.tips_mode === 'ask' || src.tips_mode === 'on' || src.tips_mode === 'off' ? src.tips_mode : null;
  return {
    supported: src.tips_supported !== false,
    mode,
    offerOpen: typeof src.tips_offer_open === 'boolean' ? src.tips_offer_open : null,
  };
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
    | Pick<
        User,
        'tips_enabled' | 'tips_seen' | 'tips_row_until' | 'tips_mode' | 'tips_supported' | 'tips_note_until' | 'tips_offer_open'
      >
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
    mode: extra.mode,
    noteUntil: typeof user.tips_note_until === 'string' ? user.tips_note_until : null,
    offerOpen: extra.offerOpen,
  });
  // Emergency kill (tips_supported false): hide everything and end an open guide, unmarked.
  if (!extra.supported && get().active) endActiveUnmarked();
  // The flag flipped off (another device): any guide in flight closes, unmarked. A mode flip alone never yanks one.
  else if (!view.enabled && extra.mode !== 'off' && get().active) endActiveUnmarked();
  persist();
  if (get().pending) scheduleFlush(0);
}

// ── write-through ────────────────────────────────────────────────────────────

const TIPS_RETRY_LADDER_MS = [5000, 15000, 45000, 120000] as const;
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
    // A PATCH response that carries none of the newer fields (rollback server): keep what the account read said.
    const hasExtras = res.tips_mode !== undefined || res.tips_supported !== undefined;
    set({
      supported: hasExtras ? extra.supported : true,
      enabled: view.enabled,
      seen: view.seen,
      ...(hasExtras ? { mode: extra.mode } : {}),
      ...(res.tips_offer_open !== undefined ? { offerOpen: extra.offerOpen } : {}),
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

/**
 * The Settings switch. ON starts a fresh period on the server (`enabled: true`; skipped guides do NOT come back by
 * themselves, only unseen pages auto-play and "Replay page tips" does the rest). OFF closes any open guide, unmarked, and
 * leaves no note (the person turned it off themselves).
 */
export function setTipsEnabled(enabled: boolean): void {
  if (!get().supported) return;
  Analytics.tipsToggled({ enabled, surface: 'settings' });
  // Settled here at once; the PATCH response brings the real period end (`tips_row_until`).
  set({ answered: true, mode: enabled ? 'on' : 'off', noteUntil: null });
  if (enabled) write({ enabled: true });
  else {
    set({ active: null });
    forgetScroll();
    write({ enabled: false });
  }
}

/** Guides that ended by `timeout` / `target_lost` in this page session: never offered again until a reload (no restart loop). */
const abandoned = new Set<GuideId>();

export function beginGuide(guide: GuideId, steps: TipDef[], opts: { replay?: boolean } = {}): void {
  // A replay is the person asking: a guide that stalled earlier in this page session does not block it.
  if (steps.length === 0 || get().active || (!opts.replay && abandoned.has(guide))) return;
  if (!get().supported) return;
  recordScroll(steps.map((tip) => findTipTarget(tip.target)));
  runCounter += 1;
  set({
    active: {
      guide,
      steps,
      index: 0,
      runId: runCounter,
      ...(opts.replay ? { replay: true } : {}),
    },
  });
}

let runCounter = 0;
let startedRun = -1;

/** Has this run drawn its first tip (so `tip_guide_started` fired)? */
function runStarted(a: ActiveGuide): boolean {
  return startedRun === a.runId;
}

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
      replay: a.replay === true,
      ...(a.guide === 'today' ? { nextUpKind: nextUpKindOf(a.steps) } : {}),
    });
  }
  const step = a.steps[a.index];
  const key = `${a.runId}:${step?.id}`;
  if (!step || announcedTips.has(key)) return;
  announcedTips.add(key);
  shownEvent(a.guide, a.index);
}

function shownEvent(guide: GuideId, index: number): void {
  Analytics.tipShown({ guide, index: index + 1 });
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

/** End the active guide for good. `done` marks it done; `skipped` marks it skipped. (There is no `acted`: guides are not interactive.) */
export function finishGuide(outcome: 'done' | 'skipped'): void {
  const a = get().active;
  if (!a) return;
  Analytics.tipGuideFinished({ guide: a.guide, outcome, lastIndex: a.index + 1, tipCount: a.steps.length });
  set({ active: null });
  // Back to where they were.
  restoreScroll();
  // Today is ONE guide that also teaches the navigation: finishing or skipping it writes `today` AND `menu_bar` (`menu_bar` is only a
  // key of the seen map, kept so the server data stays uniform for older builds).
  write({ seen: a.guide === 'today' ? { today: outcome, menu_bar: outcome } : { [a.guide]: outcome } });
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
    reportUnmarkedEnd(a, reason);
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
  reportUnmarkedEnd(a, reason);
  endActiveUnmarked();
}

/** A guide that closes unmarked: one event, `started` says whether its first tip had been drawn (false: planned, never seen). */
function reportUnmarkedEnd(a: ActiveGuide, reason: 'navigation' | 'blocker' | 'timeout' | 'target_lost'): void {
  Analytics.tipGuideInterrupted({ guide: a.guide, atIndex: a.index + 1, reason, started: runStarted(a) });
}

// ── modes and the offer ──────────────────────────────────────────────────────

/**
 * May a guide START by itself right now? Needs support and tips ON: mode `on` (inside its period); `ask` only once
 * the person said "Show me" (an unanswered question starts nothing); `off` never; a server that sent no mode: on when
 * the switch is on. The caller also requires that the guide has no `seen` entry (once per page).
 */
export function guidesMayAutoStart(): boolean {
  const s = get();
  if (!s.supported || !s.enabled || tipsForcedOff()) return false;
  if (s.mode === 'off') return false;
  if (s.mode === 'ask') return s.answered;
  return true;
}

/** "Got it" on the note: THAT note (its `tips_note_until`) is gone for this person in this browser. */
export function dismissTipsNote(): void {
  set({ noteDismissedFor: get().noteUntil ?? 'dismissed' });
  persist();
}

/** The note rendered: true exactly once per period (`tips_note_until`) per app session (not persisted). The caller then sends `tips_period_ended_note_shown`. */
let noteReportedFor: string | null = null;
export function claimNoteShown(): boolean {
  const { userId, noteUntil } = get();
  if (!userId || !noteUntil || noteReportedFor === noteUntil) return false;
  noteReportedFor = noteUntil;
  return true;
}

/**
 * The note in the Today slot after a period ended by itself: mode `off` and a `tips_note_until` STILL IN THE FUTURE (the server leaves it
 * null when the person turned tips off, in `ask` and in `on`, and a rollback server omits it; once the note window is over the server
 * KEEPS sending the past end, backend constants/tips.ts resolveTips, so the client compares it with now, like mobile isTipsNoteVisible),
 * not dismissed. Pure on its inputs.
 */
export function tipsNoteVisible(
  p: {
    supported: boolean;
    mode: TipsMode | null;
    noteUntil: string | null;
    noteDismissedFor: string | null;
  },
  now: number = Date.now()
): boolean {
  if (!p.supported || p.mode !== 'off' || !p.noteUntil || p.noteDismissedFor === p.noteUntil) return false;
  const noteEnd = Date.parse(p.noteUntil);
  return Number.isFinite(noteEnd) && now < noteEnd;
}

/**
 * Is the question "Want tips as you go?" due on a surface? Mode `ask`, not answered, supported, not forced off, and
 * `tips_offer_open`. When the server omitted that field the offer is closed on Today; the first-run form (a brand-new
 * account, nothing to expire) still asks in `ask` mode.
 */
export function tipsOfferVisible(
  s: Pick<TipsStoreState, 'supported' | 'mode' | 'answered' | 'offerOpen'>,
  surface: 'first_run' | 'today'
): boolean {
  if (!s.supported || s.mode !== 'ask' || s.answered || tipsForcedOff()) return false;
  if (s.offerOpen === null) return surface === 'first_run';
  return s.offerOpen;
}

/**
 * The question was drawn: tell the server once (`offer_shown: true`, it stamps the first-shown time and starts the offer's
 * 14 days). Not sent when the server omitted `tips_offer_open` (rollback) and not twice in a page session.
 */
export function reportOfferShown(): void {
  const s = get();
  if (!s.userId || !s.supported || s.mode !== 'ask' || s.offerOpen === null || s.offerShownSent) return;
  set({ offerShownSent: true });
  write({ offer_shown: true });
}

/** "Show me" turns tips on (a fresh period; nothing is reset); "No thanks" turns them off. Either way the question is done. */
export function answerTipsOffer(answer: 'show' | 'no_thanks', surface: 'first_run' | 'today'): void {
  // A second tap (double click) lands after the first answer settled: nothing is sent twice.
  if (!get().supported || get().answered) return;
  Analytics.tipsOfferAnswered({ surface, answer });
  Analytics.tipsToggled({ enabled: answer === 'show', surface });
  // The answer settles the mode here at once (the server's next read says the same): Show me = on, No thanks = off.
  set({ answered: true, mode: answer === 'show' ? 'on' : 'off', noteUntil: null });
  write({ enabled: answer === 'show' });
}

export function __resetTipsStoreForTests(): void {
  noteReportedFor = null;
  abandoned.clear();
  clearTimers();
  inflight = false;
  refetchHook = null;
  set({ ...INITIAL });
}
