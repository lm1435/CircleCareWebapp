import { scopedKey } from './storageScope';

/**
 * THE ONBOARDING PAYWALL'S BROWSER-LOCAL STATE.
 *
 * PORT of the two pieces of `useOnboardingProgress` that mobile's
 * `CreateCircleScreen.doCreate` reads (mobile/src/screens/circle/
 * CreateCircleScreen.tsx:254-262):
 *
 *   if (isFirstCircle && isFreeTier() && !hasSeenOnboardingPaywall) {
 *     markOnboardingPaywallSeen();   // AsyncStorage, once ever
 *     pendingFirstRunRef.current = true;   // defer the wizard
 *     navigate(OnboardingPlanSelection, { paywallContext: ONBOARDING });
 *   } else {
 *     goToFirstRunWizard(...);
 *   }
 *
 * WHY THE PLACEMENT IS WORTH PORTING AT ALL: it has been removed from mobile
 * and restored twice, and the release history is an ABA cohorted on the app
 * version at signup — 1.1.3–1.1.5 with no onboarding paywall converted 1/34
 * (2.9%); 1.1.6–1.1.10 with it converted 25/113 (22.1%). The limit-moment 402s
 * did not absorb the difference during the removal: total conversion collapsed
 * rather than redistributing, and with observation time equalised the paywall
 * cohort was AHEAD on every activation and retention measure. The webapp had
 * no onboarding paywall at all.
 *
 * TWO DIFFERENT STORAGE LIFETIMES, on purpose:
 *
 * - "Seen" is localStorage. It is a ONCE EVER decision, exactly like mobile's
 *   AsyncStorage flag: a user who declined must never be asked again by this
 *   placement, including after a browser restart.
 * - The deferred first run is sessionStorage. It is a one-shot consequence of
 *   the create that just happened, not durable state. mobile holds the
 *   equivalent in a React ref, which dies when the app is killed; a tab close
 *   is the closest web analogue, so sessionStorage is the closer match AND the
 *   safer default — a stale record cannot follow the user into a session weeks
 *   later and shove a wizard at them.
 *
 * Both are namespaced per signed-in user via `scopedKey` (see WB7 in
 * storageScope.ts): on a shared browser the second account must not
 * inherit the first account's "already seen the paywall" flag and silently
 * lose the ask.
 *
 * Every storage touch is wrapped — Safari private mode and "block all cookies"
 * throw on access, and an analytics/onboarding nicety must never be able to
 * break circle creation. On a storage failure the flags degrade to their
 * absent state, which means the paywall may be shown again on a later create;
 * that is the correct direction to fail (the user still reaches the wizard
 * either way, and the ask is what the data says is valuable).
 */

/** localStorage — "this browser has shown this user the onboarding paywall". */
export const ONBOARDING_PAYWALL_SEEN_KEY = 'cc:onboardingPaywallSeen';

/**
 * sessionStorage — WHERE TO LAND when the paywall is left. Onboarding 1.3.1 moved the paywall
 * AFTER the first med (or to the next Today), so this no longer parks the wizard: it records
 * the circle whose Today every onboarding paywall exit lands on. (The name is historical.)
 */
export const PENDING_FIRST_RUN_KEY = 'cc:pendingFirstRun';

/**
 * localStorage — "the onboarding paywall is OWED to this user" (onboarding 1.3.1, spec
 * section 7). Written at circle creation when the old condition holds (first circle, free
 * tier, not yet seen); consumed, together with writing the seen flag, at the moment the
 * paywall is actually put on screen. localStorage (not session) so closing the tab between
 * creating the circle and the next Today still owes the ask exactly once.
 */
export const ONBOARDING_PAYWALL_PENDING_KEY = 'cc:onboardingPaywallPending';

/**
 * The paywall's return target, held across a full route change: the circle id ONLY.
 *
 * First run v2 (1.4.3): the care recipient's name is NEVER written to browser storage (it
 * identifies a person; plan.md "Storage"). The record used to carry `recipientName`; nothing read
 * it (every exit navigates by id and Today reads the name from the circle), so it is gone, and a
 * record an older build left behind is rewritten without it on first read.
 */
export interface DeferredFirstRun {
  circleId: string;
}

function read(storage: 'local' | 'session', key: string): string | null {
  try {
    const store = storage === 'local' ? window.localStorage : window.sessionStorage;
    return store.getItem(key);
  } catch {
    return null;
  }
}

function write(storage: 'local' | 'session', key: string, value: string): void {
  try {
    const store = storage === 'local' ? window.localStorage : window.sessionStorage;
    store.setItem(key, value);
  } catch {
    // Storage unavailable — see the module comment for how this degrades.
  }
}

function remove(storage: 'local' | 'session', key: string): void {
  try {
    const store = storage === 'local' ? window.localStorage : window.sessionStorage;
    store.removeItem(key);
  } catch {
    // Nothing to do — a record we cannot delete is a record we could not write.
  }
}

/** Mobile's `hasSeenOnboardingPaywall`. */
export function hasSeenOnboardingPaywall(): boolean {
  return read('local', scopedKey(ONBOARDING_PAYWALL_SEEN_KEY)) !== null;
}

/**
 * Mobile's `markOnboardingPaywallSeen`. Written BEFORE navigating, never after
 * the user answers: mobile marks it at the moment of the ask
 * (CreateCircleScreen.tsx:257), so an abandoned session still counts as asked.
 * Otherwise a user who closes the tab on the paywall gets asked again on their
 * next circle, which is the nag the once-ever flag exists to prevent.
 */
export function markOnboardingPaywallSeen(): void {
  write('local', scopedKey(ONBOARDING_PAYWALL_SEEN_KEY), '1');
}

/**
 * The whole gate, in one testable place — mobile's
 * `isFirstCircle && isFreeTier() && !hasSeenOnboardingPaywall`.
 *
 * `tier` is `useSubscriptionStatus().data?.tier`. It is `undefined` until that
 * query resolves, and undefined DOES NOT open the gate: never ask someone who
 * might already be paying. In practice the query is warm long before this runs
 * (the circle picker renders NeedsCircleSelectionBanner, which subscribes to
 * it, and the user still has to open the modal and type a name).
 */
export function shouldShowOnboardingPaywall(input: {
  isFirstCircle: boolean;
  tier: string | undefined;
}): boolean {
  if (!input.isFirstCircle) return false;
  if (input.tier !== 'free') return false;
  return !hasSeenOnboardingPaywall();
}

/** The circle the onboarding paywall is owed for (bare id; never a name). */
export function markOnboardingPaywallPending(circleId: string): void {
  write('local', scopedKey(ONBOARDING_PAYWALL_PENDING_KEY), JSON.stringify({ circleId }));
}

/** The owed circle id, or null. Does not consume. */
export function peekOnboardingPaywallPending(): string | null {
  const raw = read('local', scopedKey(ONBOARDING_PAYWALL_PENDING_KEY));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { circleId?: unknown } | null;
    return parsed && typeof parsed.circleId === 'string' && parsed.circleId !== ''
      ? parsed.circleId
      : null;
  } catch {
    return null;
  }
}

export function clearOnboardingPaywallPending(): void {
  remove('local', scopedKey(ONBOARDING_PAYWALL_PENDING_KEY));
}

/**
 * Put the onboarding paywall on screen: EXACTLY ONCE. Seen flag written FIRST (an abandoned
 * tab still counts as asked), the owed record cleared, the return target parked, then the
 * route. Returns false (and does nothing) when it was already seen, which is what makes the
 * two entry points (after the first med's payoff; the next Today) safe to race.
 */
export function consumeOnboardingPaywall(input: { circleId: string }): boolean {
  if (hasSeenOnboardingPaywall()) {
    clearOnboardingPaywallPending();
    return false;
  }
  markOnboardingPaywallSeen();
  clearOnboardingPaywallPending();
  deferFirstRun({ circleId: input.circleId });
  return true;
}

/** Park the paywall's return target (the circle whose Today every exit lands on). */
export function deferFirstRun(record: DeferredFirstRun): void {
  // Explicitly the id alone: never spread a caller's object into storage.
  write('session', scopedKey(PENDING_FIRST_RUN_KEY), JSON.stringify({ circleId: record.circleId }));
}

/** Read the deferred wizard without consuming it. */
export function peekDeferredFirstRun(): DeferredFirstRun | null {
  const raw = read('session', scopedKey(PENDING_FIRST_RUN_KEY));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as (Partial<DeferredFirstRun> & Record<string, unknown>) | null;
    if (!parsed || typeof parsed.circleId !== 'string' || parsed.circleId === '') return null;
    // A record from an older build may still hold a name: rewrite it as the id alone.
    if (Object.keys(parsed).some((k) => k !== 'circleId')) deferFirstRun({ circleId: parsed.circleId });
    return { circleId: parsed.circleId };
  } catch {
    // Corrupt payload (hand-edited, or a shape from an older build). Treat it
    // as absent rather than throwing inside a render path.
    return null;
  }
}

/**
 * Read AND consume. Every consumer uses this rather than peek+clear so the
 * record cannot be delivered twice — the wizard is a once-per-circle event and
 * two consumers (the paywall's own exits and the circle picker's
 * browser-back fallback) can both reach it.
 */
export function takeDeferredFirstRun(): DeferredFirstRun | null {
  const record = peekDeferredFirstRun();
  clearDeferredFirstRun();
  return record;
}

export function clearDeferredFirstRun(): void {
  remove('session', scopedKey(PENDING_FIRST_RUN_KEY));
}

/**
 * The `location.state` OverviewPage reads to open the wizard
 * (`FirstRunLocationState` there). Three call sites now navigate with it —
 * CreateCircleModal (no paywall), UpgradePage (the paywall's exits) and
 * CirclePickerPage (the browser-back fallback) — and a typo in any one of them
 * is a silently missing wizard, so the shape is built in exactly one place.
 */
export function firstRunNavigationState(
  recipientName: string,
  required = false
): {
  firstRun: true;
  firstRunRecipientName: string;
  firstRunRequired?: true;
} {
  // `required`: the owner's FIRST circle, made by the first run (owner 2026-11-28, "force first item").
  return {
    firstRun: true,
    firstRunRecipientName: recipientName,
    ...(required ? { firstRunRequired: true as const } : {}),
  };
}
