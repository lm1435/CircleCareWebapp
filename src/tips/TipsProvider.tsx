import { Component, useEffect, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { getCurrentUser } from '@/api/users';
import { queryKeys } from '@/lib/queryKeys';
import { queryClient } from '@/lib/queryClient';
import { readFirstRunRequired } from '@/lib/firstRunRequired';
import { useAuthStore } from '@/store/authStore';
import { orderByLayout, tipsForRole, type GuideId, type TipContext, type TipDef } from './guides';
import { findTipTarget, tipTargetUnresolved } from './targets';
import {
  adoptUser,
  beginGuide,
  flushTips,
  guidesMayAutoStart,
  interruptGuide,
  setTipsRefetch,
  tipsForcedOff,
  useTipsStore,
} from './tipsStore';
import { TipOverlay } from './TipOverlay';
import {
  getGuideHost,
  guideHostsVersion,
  registerGuideHost,
  setActiveRuntime,
  somethingOnTop,
  textFieldHasFocus,
  isTextField,
  subscribeGuideHosts,
} from './tipsRuntime';

/**
 * Feeds the tips store from the account (`GET /users/me`, the shared react-query entry) and flushes pending writes when
 * the tab is visible again. Used by the provider in the app shell AND by standalone pages that read the store (the
 * Profile / Settings pages live outside `AppLayout`, so a fresh load of `/profile/tips` needs it too).
 */
export function useTipsAccountFeed(opts: { sharedClient?: boolean } = {}): void {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  // The shared client is passed explicitly: this mounts in places that must not depend on where a
  // QueryClientProvider sits (the same cache entry every other `currentUser` reader uses).
  const userQuery = useQuery(
    { queryKey: queryKeys.currentUser, queryFn: getCurrentUser, enabled: !!userId },
    opts.sharedClient ? queryClient : undefined
  );
  const refetch = userQuery.refetch;
  const data = userQuery.data;

  useEffect(() => {
    adoptUser(userId, data);
  }, [userId, data]);

  useEffect(() => {
    setTipsRefetch(() => void refetch());
    return () => setTipsRefetch(null);
  }, [refetch]);

  useEffect(() => {
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void flushTips();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, []);
}

/** If the overlay throws, the guide is interrupted (unmarked) and nothing is drawn, so `active` never stays set for a retry to throw again. */
class TipOverlayBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  componentDidCatch(): void {
    interruptGuide('blocker');
  }
  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * Mounts once inside the signed-in app shell (AppLayout). It feeds the tips store from the account read
 * (`GET /users/me`, the shared react-query entry), flushes pending writes when the tab is visible again, and
 * draws the overlay. Screens never talk to the store directly: they call `useTipGuide`.
 */
export function TipsProvider({ children }: { children?: ReactNode }): ReactElement {
  useTipsAccountFeed({ sharedClient: true });

  // Leaving the shell (browser Back to a page outside AppLayout) closes a guide that is up, unmarked.
  useEffect(() => () => interruptGuide('navigation'), []);

  const active = useTipsStore((s) => s.active);
  const { pathname } = useLocation();
  const startedAt = useRef<string | null>(null);

  // Navigation closes the guide WITHOUT marking it.
  useEffect(() => {
    if (!active) {
      startedAt.current = null;
      return;
    }
    if (startedAt.current === null) startedAt.current = pathname;
    else if (startedAt.current !== pathname) interruptGuide('navigation');
  }, [active, pathname]);

  // Something lands on top mid-guide (a paywall, a dialog, a menu): the guide closes, unmarked.
  useEffect(() => {
    if (!active || typeof MutationObserver === 'undefined') return;
    const check = (): void => {
      if (somethingOnTop()) interruptGuide();
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [active]);

  return (
    <>
      {children}
      {active ? (
        <TipOverlayBoundary key={active.runId}>
          <TipOverlay />
        </TipOverlayBoundary>
      ) : null}
    </>
  );
}

/**
 * The tips that will run, in order: those whose control is drawn right now (a control that is not, such as the Care
 * switcher on a wide screen where the sidebar replaces it, drops its tip BEFORE the start, so "1 of N" is right from the
 * first tip), with the sibling navigation tips in the order this layout draws them (`orderByLayout`).
 */
export function plannedSteps(allowed: readonly TipDef[]): TipDef[] {
  const found = new Map<TipDef, HTMLElement>();
  for (const tip of allowed) {
    const el = findTipTarget(tip.target);
    if (el) found.set(tip, el);
  }
  const drawn = allowed.filter((tip) => found.has(tip));
  return orderByLayout(drawn, (tip) => {
    const r = found.get(tip)?.getBoundingClientRect();
    return r ? { x: r.x, y: r.y } : null;
  });
}

// ── host hook ────────────────────────────────────────────────────────────────

const SETTLE_MS = import.meta.env.MODE === 'test' ? 0 : 700;
/** How long the plan waits for a control whose availability is still resolving. */
export const PLAN_WAIT_MS = import.meta.env.MODE === 'test' ? 400 : 2500;

export interface UseTipGuideOptions {
  guide: GuideId;
  /** The screen has settled: loaded, nothing pending, no first-run step on top. */
  ready: boolean;
  ctx: TipContext;
  /** Dialogs that belong to this guide's own screen (the add form is 1; Today and the menu bar 0). */
  allowedDialogs?: number;
  /**
   * False = no AUTOMATIC start (an edit form) while the screen stays registered so "Replay page tips" can start its guide.
   * Default true.
   */
  autoStart?: boolean;
  /**
   * This is the REQUIRED first-run item form. The first-run marker does not block it, but it only starts when the
   * mode allows it (`on`, or `ask` once answered "Show me"; a server that sent no mode never starts one here), and only ONE
   * guide per visit: switching the type mid-guide ends it unmarked and the other type's guide does not follow.
   */
  firstRunForm?: boolean;
}

/**
 * A screen offers its guide. The store starts it only when tips are on, the guide is unseen, nothing else is up
 * (no first run pending, no dialog, menu or sheet on top), and at least one tip's target is really on screen. Returns `holding`: the screen
 * should keep its own coaching quiet (while a guide is up, and on the first Today visit while it settles).
 */
export function useTipGuide(opts: UseTipGuideOptions): { holding: boolean } {
  const { guide, ready, allowedDialogs = 0, firstRunForm = false, autoStart = true } = opts;
  const startedOnce = useRef(false);
  // An add / edit form: a text field that has had focus in this visit ends automatic starts for the visit. (The required
  // first-run form focuses its name field on open, so it only waits for a field that has focus right now.)
  const isForm = guide.startsWith('form_') && !firstRunForm;
  const fieldTouched = useRef(false);
  useEffect(() => {
    if (!isForm) return undefined;
    if (textFieldHasFocus()) fieldTouched.current = true;
    const onFocusIn = (e: FocusEvent): void => {
      if (isTextField(e.target)) fieldTouched.current = true;
    };
    document.addEventListener('focusin', onFocusIn, true);
    return () => document.removeEventListener('focusin', onFocusIn, true);
  }, [isForm]);
  const ctxRef = useRef(opts.ctx);
  ctxRef.current = opts.ctx;
  const mayStart = useTipsStore(
    (s) =>
      s.supported &&
      s.enabled &&
      s.mode !== 'off' &&
      (s.mode === 'ask' ? s.answered : true) &&
      // A server that sent no mode (rollback) never starts a guide on the required first-run form.
      (!firstRunForm || s.mode !== null)
  );
  const enabled = mayStart && !tipsForcedOff();
  const seen = useTipsStore((s) => s.seen[guide]);
  const active = useTipsStore((s) => s.active);
  const [settling, setSettling] = useState(false);

  // The screen offers its guide to "Replay page tips" while it is settled. Today's screen hosts `today` under either guide id
  // (it runs the short navigation guide once Today was seen, but a replay is always the full Today guide).
  const allowedRef = useRef(allowedDialogs);
  allowedRef.current = allowedDialogs;
  const firstRunRef = useRef(firstRunForm);
  firstRunRef.current = firstRunForm;
  useEffect(() => {
    if (!ready) return undefined;
    const host = {
      ctx: () => ctxRef.current,
      get allowedDialogs() {
        return allowedRef.current;
      },
      get firstRunForm() {
        return firstRunRef.current;
      },
    };
    return registerGuideHost(guide, host);
  }, [ready, guide]);

  useEffect(() => {
    if (!ready || !autoStart || !enabled || seen !== undefined || active) {
      setSettling(false);
      return;
    }
    if (readFirstRunRequired() !== null && !firstRunForm) {
      setSettling(false);
      return;
    }
    if (firstRunForm && startedOnce.current) {
      setSettling(false);
      return;
    }
    setSettling(guide === 'today');
    let timer = 0;
    let waitedSince = 0;
    const attempt = (): void => {
      setSettling(false);
      const st = useTipsStore.getState();
      if (!guidesMayAutoStart() || st.active || st.seen[guide]) return;
      // Never while a text field has focus (the keyboard is up on a phone, the person is typing): wait for it to leave.
      // On an add / edit form, once any field has had focus in this visit the guide does not start by itself in this visit.
      // (The required first-run form focuses its name field on open: that is not typing, so it neither waits nor counts.)
      if (isForm && fieldTouched.current) return;
      if (!firstRunForm && textFieldHasFocus()) {
        timer = window.setTimeout(attempt, 500);
        return;
      }
      if (readFirstRunRequired() !== null && !firstRunForm) return;
      if (firstRunForm && startedOnce.current) return;
      setActiveRuntime({ allowedCovers: allowedDialogs, ctx: ctxRef.current });
      // Re-checked right before starting (not only before the settle wait).
      if (somethingOnTop()) return;
      const allowed = tipsForRole(guide, ctxRef.current);
      // A tip whose control exists but is only waiting for its availability (Ask while access resolves): the plan
      // waits for it, bounded; after that it plans without it and does not record the navigation as seen.
      const unresolved = allowed.filter((tip) => tipTargetUnresolved(tip.target));
      if (unresolved.length > 0) {
        if (waitedSince === 0) waitedSince = Date.now();
        if (Date.now() - waitedSince < PLAN_WAIT_MS) {
          timer = window.setTimeout(attempt, 250);
          return;
        }
      }
      const steps = plannedSteps(allowed);
      if (steps.length === 0) return;
      if (firstRunForm) startedOnce.current = true;
      beginGuide(guide, steps);
    };
    timer = window.setTimeout(attempt, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [ready, autoStart, enabled, seen, active, guide, allowedDialogs, firstRunForm, isForm]);

  // Leaving the screen closes its guide without marking it. (Declared first: on unmount this cleanup runs before
  // the guide one, to report why it ended. The scroll is never restored on an interruption.)
  const unmounting = useRef(false);
  useEffect(
    () => () => {
      unmounting.current = true;
    },
    []
  );
  useEffect(
    () => () => {
      if (useTipsStore.getState().active?.guide === guide) interruptGuide(unmounting.current ? 'navigation' : 'blocker');
    },
    [guide]
  );

  return { holding: active?.guide === guide || settling };
}

/** The tip context a screen builds from what it already knows. */
export function tipContext(p: {
  canEdit: boolean;
  canConfirmDose?: boolean;
  isSelfCare: boolean;
  name: string;
}): TipContext {
  return {
    canEdit: p.canEdit,
    canConfirmDose: p.canConfirmDose ?? p.canEdit,
    isSelfCare: p.isSelfCare,
    name: p.name,
  };
}

// ── replay ───────────────────────────────────────────────────────────────────

let replayInflight = false;

/**
 * "Replay page tips": start THIS page's guide from tip 1 now, whatever was seen (also a guide the person skipped). Local: no server write and no endpoint. It
 * honours the blockers of a normal start (a dialog, menu or paywall on top, the required first run), waits the same
 * bounded time for a control that is still resolving, never runs twice at once, and works again and again in the same
 * visit (a guide that stalled earlier in this page session does not block it).
 */
export async function replayGuide(guide: GuideId): Promise<boolean> {
  if (replayInflight || useTipsStore.getState().active) return false;
  const host = getGuideHost(guide);
  if (!host) return false;
  const st = useTipsStore.getState();
  if (!st.supported || !st.enabled || st.mode !== 'on' || tipsForcedOff()) return false;
  replayInflight = true;
  try {
    const ctx = host.ctx();
    const allowed = tipsForRole(guide, ctx);
    let waitedSince = 0;
    for (;;) {
      if (getGuideHost(guide) !== host || useTipsStore.getState().active) return false;
      if (readFirstRunRequired() !== null && !host.firstRunForm) return false;
      setActiveRuntime({ allowedCovers: host.allowedDialogs, ctx });
      if (somethingOnTop()) return false;
      const unresolved = allowed.filter((tip) => tipTargetUnresolved(tip.target));
      if (unresolved.length === 0 || (waitedSince !== 0 && Date.now() - waitedSince >= PLAN_WAIT_MS)) {
        const steps = plannedSteps(allowed);
        if (steps.length === 0) return false;
        beginGuide(guide, steps, { replay: true });
        return true;
      }
      if (waitedSince === 0) waitedSince = Date.now();
      await new Promise((r) => window.setTimeout(r, 250));
    }
  } finally {
    replayInflight = false;
  }
}

/** Does this page offer a guide with at least one tip for this viewer? (A replay button needs one to start.) */
export function useGuideHostTips(guide: GuideId): number {
  useSyncExternalStore(subscribeGuideHosts, guideHostsVersion, guideHostsVersion);
  const host = getGuideHost(guide);
  return host ? tipsForRole(guide, host.ctx()).length : 0;
}
