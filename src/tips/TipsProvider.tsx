import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { getCurrentUser } from '@/api/users';
import { queryKeys } from '@/lib/queryKeys';
import { queryClient } from '@/lib/queryClient';
import { readFirstRunRequired } from '@/lib/firstRunRequired';
import { useAuthStore } from '@/store/authStore';
import { tipsForRole, type GuideId, type TipContext } from './guides';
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
import { setActiveRuntime, somethingOnTop } from './tipsRuntime';

/**
 * Mounts once inside the signed-in app shell (AppLayout). It feeds the tips store from the account read
 * (`GET /users/me`, the shared react-query entry), flushes pending writes when the tab is visible again, and
 * draws the overlay. Screens never talk to the store directly: they call `useTipGuide`.
 */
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

export function TipsProvider({ children }: { children?: ReactNode }): ReactElement {
  useTipsAccountFeed({ sharedClient: true });

  const active = useTipsStore((s) => s.active);
  const { pathname } = useLocation();
  const startedAt = useRef<string | null>(null);

  // Navigation closes the guide WITHOUT marking it (a pointed-at control that was clicked ended it as `acted`
  // before this runs).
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
      {active ? <TipOverlay /> : null}
    </>
  );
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
   * This is the REQUIRED first-run item form. The first-run marker does not block it, but it only starts when the
   * mode allows it (`on`, or `ask` once answered "Show me"; an older backend never starts one here), and only ONE
   * guide per visit: switching the type mid-guide ends it unmarked and the other type's guide does not follow.
   */
  firstRunForm?: boolean;
}

/**
 * A screen offers its guide. The store starts it only when tips are on, the guide is unseen, nothing else is up
 * (no first run or resume pending, no dialog, menu or sheet on top), the sequencing allows it (the menu bar waits
 * for a LATER Today visit) and at least one tip's target is really on screen. Returns `holding`: the screen
 * should keep its own coaching quiet (while a guide is up, and on the first Today visit while it settles).
 */
export function useTipGuide(opts: UseTipGuideOptions): { holding: boolean } {
  const { guide, ready, allowedDialogs = 0, firstRunForm = false } = opts;
  const startedOnce = useRef(false);
  const ctxRef = useRef(opts.ctx);
  ctxRef.current = opts.ctx;
  const mayStart = useTipsStore(
    (s) =>
      s.supported &&
      s.enabled &&
      s.mode !== 'off' &&
      (s.mode === 'ask' ? s.answered : true) &&
      // An older backend (no mode) keeps today's rule: never during the required first run.
      (!firstRunForm || s.mode !== null)
  );
  const enabled = mayStart && !tipsForcedOff();
  const seen = useTipsStore((s) => s.seen[guide]);
  const active = useTipsStore((s) => s.active);
  const [settling, setSettling] = useState(false);

  useEffect(() => {
    if (!ready || !enabled || seen !== undefined || active) {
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
      if (readFirstRunRequired() !== null && !firstRunForm) return;
      if (firstRunForm && startedOnce.current) return;
      // The navigation on its own (an account that already saw Today's guide): the next time it lands on Today, in
      // the same session, but never straight after another guide on this visit. Care starts on its first open.
      if (guide === 'menu_bar' && st.guideShownThisVisit) return;
      // Only `today: done` earns the short navigation guide: someone who SKIPPED tips sees no more until they turn tips back on.
      if (guide === 'menu_bar' && st.seen.today === 'skipped') return;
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
      const steps = allowed.filter((tip) => findTipTarget(tip.target) !== null);
      if (steps.length === 0) return;
      if (firstRunForm) startedOnce.current = true;
      beginGuide(guide, steps, { deferNav: unresolved.length > 0 });
    };
    timer = window.setTimeout(attempt, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [ready, enabled, seen, active, guide, allowedDialogs, firstRunForm]);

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

/** The activation check the Tips row and the Settings switch share. */
export function useTipsSupported(): boolean {
  return useTipsStore((s) => s.supported);
}
