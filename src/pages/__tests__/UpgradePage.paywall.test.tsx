import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router-dom';
import type { ReactElement } from 'react';
import '@/i18n';
import { ToastProvider } from '@/components/ui';
import { markEarnedUpsellPresented, resetEarnedUpsellSession } from '@/lib/earnedUpsellSession';

/**
 * THE WEB PAYWALL'S ANALYTICS AND ITS ONWARD NAVIGATION.
 *
 * Two things are asserted here and they are the whole point of the task:
 *
 * 1. Every `plan_selection_*` / `paywall_dismissed` event carries the
 *    `paywall_context` mobile sends. The 1.1.3–1.1.10 ABA (2.9% vs 22.1%) is
 *    computed by splitting on that property; a wrong or missing value does not
 *    merge into another cohort, it silently creates a third.
 * 2. The parked return target SURVIVES the route change (every exit lands on Today). The routes below
 *    are real — the wizard hand-off is proved by rendering the destination and
 *    reading its `location.state`, not by asserting a mocked navigate() call.
 *    A mocked navigate would pass even if OverviewPage could never open.
 */

// The "Your circle" hero's data (1.4.4 build 18): no circle here, so the logo alone and the context's own
// headline. UpgradePage.yourCircle.test.tsx owns the hero and the named headline.
vi.mock('@/hooks/usePaywallCircle', () => ({
  usePaywallCircle: () => ({ recipientName: null, avatars: [], more: 0 }),
}));
vi.mock('@/hooks/useWebBilling', () => ({
  useWebPlans: vi.fn(),
  usePurchasePlan: vi.fn(),
  useManageSubscription: vi.fn(),
}));
vi.mock('@/hooks/useSubscriptionStatus', () => ({ useSubscriptionStatus: vi.fn() }));
vi.mock('@/hooks/useEffectivePremium', async () => import('@/test/backendOnlyEffectivePremium'));
vi.mock('@/lib/purchases', () => ({
  isUserCancelledError: vi.fn(() => false),
}));
vi.mock('@/lib/webBillingConfig', () => ({
  isWebBillingConfigured: vi.fn(() => true),
}));
// The country gate's FIRST signal (`users.timezone`); the second is the
// browser zone, pinned further down. This file gives the page no
// QueryClientProvider and the gate is not what it is testing, so the hook is
// injected with an allowed zone — exactly as `pickerCoarsePointer.test.tsx`
// injects `useHourCycle`. `UpgradePage.test.tsx` owns the gate's coverage.
vi.mock('@/hooks/useAccountTimezone', () => ({
  useAccountTimezone: () => ({
    timezone: 'America/New_York',
    isPending: false,
    refetch: vi.fn(),
  }),
}));
vi.mock('@/lib/analytics', () => ({
  Analytics: {
    planSelectionViewed: vi.fn(),
    planSelectionFreeSelected: vi.fn(),
    planSelectionSubscribed: vi.fn(),
    planSelectionTrialStarted: vi.fn(),
    purchaseCompleted: vi.fn(),
    trialStarted: vi.fn(),
    planSelectionPurchaseCancelled: vi.fn(),
    planSelectionPlanChanged: vi.fn(),
    planSelectionDetailsToggled: vi.fn(),
    planSelectionCtaTapped: vi.fn(),
    planSelectionLegalOpened: vi.fn(),
    paywallDismissed: vi.fn(),
    paywallShown: vi.fn(),
  },
}));

import { useWebPlans, usePurchasePlan, useManageSubscription } from '@/hooks/useWebBilling';
import { useSubscriptionStatus } from '@/hooks/useSubscriptionStatus';
import { Analytics } from '@/lib/analytics';
import { deferFirstRun, peekDeferredFirstRun } from '@/lib/onboardingPaywall';
import { useAuthStore } from '@/store/authStore';
import UpgradePage from '@/pages/UpgradePage';

const mockedPlans = useWebPlans as unknown as ReturnType<typeof vi.fn>;
const mockedPurchase = usePurchasePlan as unknown as ReturnType<typeof vi.fn>;
const mockedManage = useManageSubscription as unknown as ReturnType<typeof vi.fn>;
const mockedStatus = useSubscriptionStatus as unknown as ReturnType<typeof vi.fn>;

const mutate = vi.fn();

function expectToday(node: HTMLElement): void {
  expect(node).toHaveTextContent('today for circle-9');
  // No wizard to replay: the wizard already ran before the paywall.
  expect(node).toHaveAttribute('data-first-run', 'false');
}

/**
 * Stands in for OverviewPage (TODAY). Onboarding 1.3.1 moved the paywall AFTER the first-run
 * wizard, so every onboarding exit lands on Today with NO wizard state: the probe renders
 * `today` and flags a leftover first-run state as a failure.
 */
function CircleProbe(): ReactElement {
  const { circleId } = useParams<{ circleId: string }>();
  const state = useLocation().state as { firstRun?: boolean } | null;
  return (
    <div>
      <p data-testid="today" data-first-run={String(!!state?.firstRun)}>
        today for {circleId}
      </p>
    </div>
  );
}

function renderAt(state: unknown): ReturnType<typeof render> {
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/upgrade', state }]}>
      <ToastProvider>
        <Routes>
          <Route path="/upgrade" element={<UpgradePage />} />
          <Route path="/circles" element={<p data-testid="picker">circle picker</p>} />
          <Route path="/circles/:circleId" element={<CircleProbe />} />
          <Route path="/profile" element={<p data-testid="profile">profile</p>} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>
  );
}

/** Let the unmount-dismissal effect arm (it defers past a macrotask so React
 *  StrictMode's simulated remount cannot trip it). */
const flushArming = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function plan(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    rcPackage: {},
    identifier: '$rc_annual',
    formattedPrice: '$59.99',
    priceMicros: 59_990_000,
    currency: 'USD',
    hasFreeTrial: false,
    trialPeriod: null,
    ...overrides,
  };
}

/**
 * The country gate's SECOND signal, which the page reads straight off `Intl`
 * rather than through the mocked hook above. It has to be pinned: unpinned it
 * is the runner's own `TZ`, and `scripts/run-unit-timezones.sh` runs this
 * suite under UTC, Asia/Tokyo, Pacific/Midway and seven more — every one of
 * which would send this file's paywall to the app-store card and fail every
 * analytics assertion in it. The gate has its own coverage in
 * `UpgradePage.test.tsx`; here it just has to stay out of the way.
 */
const realResolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
beforeEach(() => {
  Intl.DateTimeFormat.prototype.resolvedOptions = function resolvedOptions(
    this: Intl.DateTimeFormat
  ) {
    return { ...realResolvedOptions.call(this), timeZone: 'America/New_York' };
  };
});
afterEach(() => {
  Intl.DateTimeFormat.prototype.resolvedOptions = realResolvedOptions;
});

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  useAuthStore.setState({
    user: { id: 'user-1', email: 'u@example.com' } as never,
    isAuthenticated: true,
  });
  mockedStatus.mockReturnValue({ data: { tier: 'free' } });
  mockedPlans.mockReturnValue({
    data: {
      monthly: plan({ identifier: '$rc_monthly', formattedPrice: '$6.99', priceMicros: 6_990_000 }),
      annual: plan(),
    },
    isLoading: false,
    isError: false,
  });
  mockedPurchase.mockReturnValue({ mutate, isPending: false });
  mockedManage.mockReturnValue({ mutate: vi.fn(), isPending: false });
});

describe('UpgradePage — paywall_shown (onboarding 1.3.1)', () => {
  it('fires once with the trigger the opener passed, voice_try_used false', () => {
    renderAt({ paywallContext: 'onboarding', paywallTrigger: 'after_first_med' });
    expect(Analytics.paywallShown).toHaveBeenCalledTimes(1);
    expect(Analytics.paywallShown).toHaveBeenCalledWith('after_first_med', false, 'default');
  });

  it('defaults to the onboarding trigger (the no-first-med path)', () => {
    renderAt({ paywallContext: 'onboarding' });
    expect(Analytics.paywallShown).toHaveBeenCalledWith('onboarding', false, 'default');
  });

  it('an unrecognised trigger is read as onboarding, never invented', () => {
    renderAt({ paywallContext: 'onboarding', paywallTrigger: 'bogus' });
    expect(Analytics.paywallShown).toHaveBeenCalledWith('onboarding', false, 'default');
  });

  it('is NOT fired for any other paywall context', () => {
    renderAt({ paywallContext: 'capacity', paywallTrigger: 'after_first_med' });
    expect(Analytics.paywallShown).not.toHaveBeenCalled();
  });

  it('leaving by browser Back drops the parked return target', async () => {
    deferFirstRun({ circleId: 'circle-9' });
    const { unmount } = renderAt({ paywallContext: 'onboarding' });
    await flushArming();
    unmount();
    expect(peekDeferredFirstRun()).toBeNull();
  });
});

describe('UpgradePage — paywall_context', () => {
  it('reports the view with the context it was opened from', () => {
    renderAt({ paywallContext: 'onboarding' });

    expect(Analytics.planSelectionViewed).toHaveBeenCalledWith('onboarding', { trialShown: false, defaultPlan: 'annual', variant: 'default', hasMemberAvatars: false });
  });

  it.each(['capacity', 'invite_cap', 'feature', 'general'] as const)(
    'reports the view with the %s context from an existing entry point',
    (context) => {
      renderAt({ paywallContext: context });

      expect(Analytics.planSelectionViewed).toHaveBeenCalledWith(context, { trialShown: false, defaultPlan: 'annual', hasMemberAvatars: false });
    }
  );

  // 'invite_cap' is split out of 'capacity' for the FUNNEL only — the page a
  // capped inviter lands on is the same page a capped circle-creator lands
  // on. Copy is keyed on `onboarding` alone, so this proves nothing renders
  // blank and nothing changes between the two.
  it('renders the invite_cap paywall with the same copy and exits as capacity', async () => {
    const user = userEvent.setup();
    const { unmount } = renderAt({ paywallContext: 'capacity' });
    const capacityHeading = screen.getByRole('heading', { level: 1 }).textContent;
    const capacitySubscribe = screen.getByRole('button', { name: 'Subscribe: $59.99/yr' }).textContent;
    unmount();
    vi.clearAllMocks();

    renderAt({ paywallContext: 'invite_cap' });

    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading.textContent).toBe(capacityHeading);
    expect(heading.textContent?.trim()).not.toBe('');
    expect(screen.getByRole('button', { name: 'Subscribe: $59.99/yr' }).textContent).toBe(capacitySubscribe);
    expect(screen.queryByRole('button', { name: /Continue with Free plan/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Share the care with everyone who helps.' })
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Close' }));

    expect(await screen.findByTestId('profile')).toBeInTheDocument();
    expect(Analytics.paywallDismissed).toHaveBeenCalledWith(
      'invite_cap',
      expect.objectContaining({ method: 'close' }),
      undefined
    );
  });

  it('falls back to general for an un-instrumented or forged entry', () => {
    // `location.state` is user-reachable via history.pushState. An unknown
    // value must land in an EXISTING bucket, never invent a cohort.
    renderAt({ paywallContext: 'not-a-real-context' });

    expect(Analytics.planSelectionViewed).toHaveBeenCalledWith('general', { trialShown: false, defaultPlan: 'annual', hasMemberAvatars: false });
  });

  it('falls back to general when the entry carried no state at all', () => {
    renderAt(null);

    expect(Analytics.planSelectionViewed).toHaveBeenCalledWith('general', { trialShown: false, defaultPlan: 'annual', hasMemberAvatars: false });
  });
});

describe('UpgradePage — declining the onboarding paywall', () => {
  it('shows the explicit free-plan affordance ONLY on the onboarding context', () => {
    const { unmount } = renderAt({ paywallContext: 'onboarding' });
    expect(screen.getByRole('button', { name: /Continue with Free plan/i })).toBeInTheDocument();
    unmount();

    renderAt({ paywallContext: 'capacity' });
    expect(
      screen.queryByRole('button', { name: /Continue with Free plan/i })
    ).not.toBeInTheDocument();
  });

  it('continuing free reports the choice, the dismissal, and OPENS THE WIZARD', async () => {
    const user = userEvent.setup();
    deferFirstRun({ circleId: 'circle-9' });
    renderAt({ paywallContext: 'onboarding' });

    await user.click(screen.getByRole('button', { name: /Continue with Free plan/i }));

    expect(Analytics.planSelectionFreeSelected).toHaveBeenCalledWith('onboarding', 'default');
    // Mobile fires free_selected and THEN dismisses (PlanSelectionScreen:737).
    expect(Analytics.paywallDismissed).toHaveBeenCalledWith(
      'onboarding',
      expect.objectContaining({ method: 'continue_free' }),
      'default'
    );
    // Declining leads to the wizard, not a dead end — the deferral survived a
    // full route change.
    expectToday(await screen.findByTestId('today'));
    expect(peekDeferredFirstRun()).toBeNull();
  });

  it('the top-corner "Continue free" (it replaces the X) reaches Today; no separate back link', async () => {
    const user = userEvent.setup();
    deferFirstRun({ circleId: 'circle-9' });
    renderAt({ paywallContext: 'onboarding' });

    // One free button plus the close control (spec §8): no "Not now" / "Back to Settings".
    expect(screen.queryByRole('button', { name: 'Back to Settings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Not now' })).not.toBeInTheDocument();
    // NEGATIVE: the X is gone on the onboarding paywall.
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    await user.click(screen.getByTestId('upgrade-continue-free'));

    expectToday(await screen.findByTestId('today'));
    expect(Analytics.paywallDismissed).toHaveBeenCalledWith(
      'onboarding',
      expect.objectContaining({ method: 'continue_free' }),
      'default'
    );
  });

  it('records a dismissal exactly ONCE even though the exit also unmounts the page', async () => {
    const user = userEvent.setup();
    deferFirstRun({ circleId: 'circle-9' });
    renderAt({ paywallContext: 'onboarding' });
    await flushArming();

    await user.click(screen.getByRole('button', { name: /Continue with Free plan/i }));
    await screen.findByTestId('today');

    expect(Analytics.paywallDismissed).toHaveBeenCalledTimes(1);
  });

  it('records a dismissal when the user leaves without touching any control', async () => {
    const { unmount } = renderAt({ paywallContext: 'onboarding' });
    await flushArming();

    // Browser Back / tab close: no control on the page is ever clicked. Mobile
    // hears the same exit through `beforeRemove`.
    unmount();

    expect(Analytics.paywallDismissed).toHaveBeenCalledWith(
      'onboarding',
      expect.objectContaining({ method: 'back' }),
      'default'
    );
  });

  it('falls back to the circle picker when the deferral is already gone', async () => {
    const user = userEvent.setup();
    renderAt({ paywallContext: 'onboarding' });

    await user.click(screen.getByRole('button', { name: /Continue with Free plan/i }));

    // Never a dead end, even with sessionStorage blocked or a second tab.
    expect(await screen.findByTestId('picker')).toBeInTheDocument();
  });

  it('keeps the original destination for a non-onboarding context', async () => {
    const user = userEvent.setup();
    // A stale deferral must NOT hijack a capacity paywall's back link.
    deferFirstRun({ circleId: 'circle-9' });
    renderAt({ paywallContext: 'capacity' });

    await user.click(screen.getByRole('button', { name: 'Close' }));

    expect(await screen.findByTestId('profile')).toBeInTheDocument();
    expect(Analytics.paywallDismissed).toHaveBeenCalledWith(
      'capacity',
      expect.objectContaining({ method: 'close' }),
      undefined
    );
    expect(peekDeferredFirstRun()).not.toBeNull();
  });
});

describe('UpgradePage — purchase', () => {
  it('reports the subscription with the plan term and the context', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_plan, opts) => opts?.onSuccess?.());
    renderAt({ paywallContext: 'onboarding' });

    await user.click(screen.getByRole('button', { name: 'Subscribe: $59.99/yr' }));

    expect(Analytics.planSelectionSubscribed).toHaveBeenCalledWith('annual', 'onboarding', 'default');
    // No trial on this offer, so no trial event.
    expect(Analytics.planSelectionTrialStarted).not.toHaveBeenCalled();
  });

  it('reports a trial start IN ADDITION to the subscription when the offer has one', async () => {
    const user = userEvent.setup();
    mockedPlans.mockReturnValue({
      data: { monthly: null, annual: plan({ hasFreeTrial: true, trialPeriod: { number: 7, unit: 'day' } }) },
      isLoading: false,
      isError: false,
    });
    mutate.mockImplementation((_plan, opts) => opts?.onSuccess?.());
    renderAt({ paywallContext: 'general' });

    await user.click(screen.getByRole('button', { name: 'Start 7-day free trial' }));

    expect(Analytics.planSelectionSubscribed).toHaveBeenCalledWith('annual', 'general', undefined);
    expect(Analytics.planSelectionTrialStarted).toHaveBeenCalledWith('annual', 'general', undefined);
  });

  it('reports the MONTHLY term when the monthly plan is the one bought', async () => {
    const user = userEvent.setup();
    mockedPlans.mockReturnValue({
      data: { monthly: plan({ identifier: '$rc_monthly' }), annual: null },
      isLoading: false,
      isError: false,
    });
    mutate.mockImplementation((_plan, opts) => opts?.onSuccess?.());
    renderAt({ paywallContext: 'onboarding' });

    await user.click(screen.getByRole('button', { name: 'Subscribe: $59.99/mo' }));

    expect(Analytics.planSelectionSubscribed).toHaveBeenCalledWith('monthly', 'onboarding', 'default');
  });

  it('reports a cancelled checkout without calling it a dismissal or a sale', async () => {
    const user = userEvent.setup();
    const purchases = await import('@/lib/purchases');
    (purchases.isUserCancelledError as unknown as ReturnType<typeof vi.fn>).mockReturnValue(true);
    mutate.mockImplementation((_plan, opts) => opts?.onError?.(new Error('cancelled')));
    renderAt({ paywallContext: 'onboarding' });
    await flushArming();

    await user.click(screen.getByRole('button', { name: 'Subscribe: $59.99/yr' }));

    expect(Analytics.planSelectionPurchaseCancelled).toHaveBeenCalledWith('annual', 'onboarding', 'default');
    expect(Analytics.planSelectionSubscribed).not.toHaveBeenCalled();
    // The user is still sitting on the paywall — a later exit is the dismissal.
    expect(Analytics.paywallDismissed).not.toHaveBeenCalled();
    (purchases.isUserCancelledError as unknown as ReturnType<typeof vi.fn>).mockReturnValue(false);
  });

  it('is NOT a dismissal — buying is the opposite of declining', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_plan, opts) => opts?.onSuccess?.());
    renderAt({ paywallContext: 'onboarding' });
    await flushArming();

    await user.click(screen.getByRole('button', { name: 'Subscribe: $59.99/yr' }));
    await screen.findByText(/Welcome to Premium/i);

    expect(Analytics.paywallDismissed).not.toHaveBeenCalled();
  });

  it('still runs the deferred wizard after a purchase', async () => {
    const user = userEvent.setup();
    deferFirstRun({ circleId: 'circle-9' });
    mutate.mockImplementation((_plan, opts) => opts?.onSuccess?.());
    renderAt({ paywallContext: 'onboarding' });

    await user.click(screen.getByRole('button', { name: 'Subscribe: $59.99/yr' }));
    await user.click(await screen.findByRole('button', { name: 'Continue' }));

    // A paying first-circle owner needs the setup wizard just as much.
    expectToday(await screen.findByTestId('today'));
  });
});

describe('UpgradePage — onboarding copy', () => {
  it('uses mobile onboarding headline on the onboarding context only', () => {
    const { unmount } = renderAt({ paywallContext: 'onboarding' });
    expect(
      screen.getByRole('heading', { name: 'Share the care with everyone who helps.' })
    ).toBeInTheDocument();
    unmount();

    renderAt({ paywallContext: 'general' });
    expect(
      screen.queryByRole('heading', { name: 'Share the care with everyone who helps.' })
    ).not.toBeInTheDocument();
  });
});

describe('UpgradePage — degraded states still reach the wizard', () => {
  it('delivers the deferral even when checkout is unavailable', async () => {
    const user = userEvent.setup();
    deferFirstRun({ circleId: 'circle-9' });
    mockedPlans.mockReturnValue({ data: undefined, isLoading: false, isError: true });
    renderAt({ paywallContext: 'onboarding' });

    await user.click(screen.getByRole('button', { name: 'Not now' }));

    await waitFor(() => expect(screen.getByTestId('today')).toBeInTheDocument());
  });
});

describe('UpgradePage — reports the earned-ask outcome back (PK28(1))', () => {
  const handlers = () => ({ onDismissed: vi.fn(), onAccepted: vi.fn() });
  beforeEach(() => resetEarnedUpsellSession());

  it('leaving an earned_invite paywall writes the durable dismissal once', async () => {
    const h = handlers();
    markEarnedUpsellPresented('user-1', h);
    const { unmount } = renderAt({ paywallContext: 'earned_invite' });
    await flushArming();
    unmount();
    expect(h.onDismissed).toHaveBeenCalledTimes(1);
    expect(h.onAccepted).not.toHaveBeenCalled();
  });

  it('tapping Subscribe is an acceptance, NOT a dismissal', async () => {
    const user = userEvent.setup();
    const h = handlers();
    markEarnedUpsellPresented('user-1', h);
    renderAt({ paywallContext: 'earned_meds' });
    await flushArming();
    await user.click(screen.getByRole('button', { name: 'Subscribe: $59.99/yr' }));
    expect(h.onAccepted).toHaveBeenCalledTimes(1);
    expect(h.onDismissed).not.toHaveBeenCalled();
  });

  it('a limit-moment paywall (capacity) never touches the earned handlers', async () => {
    const h = handlers();
    markEarnedUpsellPresented('user-1', h);
    const { unmount } = renderAt({ paywallContext: 'capacity' });
    await flushArming();
    unmount();
    expect(h.onDismissed).not.toHaveBeenCalled();
  });
});
