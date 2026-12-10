import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '@/i18n';
import { ToastProvider } from '@/components/ui';
import { useAuthStore } from '@/store/authStore';
import { deferFirstRun } from '@/lib/onboardingPaywall';
import { firstRunFunnel, resetFirstRunFunnelForTests } from '@/lib/firstRunFunnel';

// First-run funnel on the web onboarding paywall (owner 2026-12-07: is every step tracked for drop-off?).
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
vi.mock('@/lib/purchases', () => ({ isUserCancelledError: vi.fn(() => false) }));
vi.mock('@/lib/webBillingConfig', () => ({ isWebBillingConfigured: vi.fn(() => true) }));
vi.mock('@/hooks/useAccountTimezone', () => ({
  useAccountTimezone: () => ({ timezone: 'America/New_York', isPending: false, refetch: vi.fn() }),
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
    trialChargeNoticeShown: vi.fn(),
  },
}));

import { useWebPlans, usePurchasePlan, useManageSubscription } from '@/hooks/useWebBilling';
import { useSubscriptionStatus } from '@/hooks/useSubscriptionStatus';
import UpgradePage from '@/pages/UpgradePage';

// The shifts paywall's example times read the viewer's clock (needs a QueryClient the page tests do not mount).
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));

const mockedPlans = useWebPlans as unknown as ReturnType<typeof vi.fn>;
const mockedPurchase = usePurchasePlan as unknown as ReturnType<typeof vi.fn>;
const mockedManage = useManageSubscription as unknown as ReturnType<typeof vi.fn>;
const mockedStatus = useSubscriptionStatus as unknown as ReturnType<typeof vi.fn>;

const CIRCLE = 'circle-1';
const ANNUAL = {
  rcPackage: {},
  identifier: '$rc_annual',
  formattedPrice: '$59.99',
  priceMicros: 59_990_000,
  currency: 'USD',
  hasFreeTrial: true,
  trialPeriod: { number: 7, unit: 'day' },
};

function signIn(id: string): void {
  useAuthStore.setState({ user: { id, email: `${id}@x.com` } as never, isAuthenticated: true });
}

function renderAt(state: unknown): void {
  render(
    <MemoryRouter initialEntries={[{ pathname: '/upgrade', state }]}>
      <ToastProvider>
        <Routes>
          <Route path="/upgrade" element={<UpgradePage />} />
          <Route path="/circles/:circleId" element={<p>today</p>} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>
  );
}
const ONBOARDING = { paywallContext: 'onboarding', paywallTrigger: 'after_first_med' };

const realResolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
beforeEach(async () => {
  Intl.DateTimeFormat.prototype.resolvedOptions = function resolvedOptions(this: Intl.DateTimeFormat) {
    return { ...realResolvedOptions.call(this), timeZone: 'America/New_York' };
  };
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  await i18n.changeLanguage('en');
  signIn('user-1');
  deferFirstRun({ circleId: CIRCLE });
  mockedStatus.mockReturnValue({ data: { tier: 'free' } });
  mockedPlans.mockReturnValue({ data: { annual: ANNUAL, monthly: null }, isLoading: false, isError: false });
  mockedPurchase.mockReturnValue({ mutate: vi.fn(), isPending: false });
  mockedManage.mockReturnValue({ mutate: vi.fn(), isPending: false });
});
afterEach(() => {
  Intl.DateTimeFormat.prototype.resolvedOptions = realResolvedOptions;
  vi.restoreAllMocks();
  useAuthStore.setState({ user: null, isAuthenticated: false });
});


describe('web onboarding paywall: first-run funnel', () => {
  beforeEach(() => resetFirstRunFunnelForTests());

  const leave = async (): Promise<void> => {
    await userEvent.click(screen.getAllByRole('button', { name: /not now|free plan|continue free/i })[0]);
  };

  it('POSITIVE: during a first run it is viewed, completed on leaving, then Today', async () => {
    firstRunFunnel.viewed('all_set');
    const viewed = vi.spyOn(firstRunFunnel, 'viewed');
    const completed = vi.spyOn(firstRunFunnel, 'completed');
    renderAt(ONBOARDING);
    expect(viewed.mock.calls.map((c) => c[0])).toEqual(['paywall']);
    await leave();
    expect(completed.mock.calls.map((c) => c[0])).toEqual(['paywall']);
    expect(viewed.mock.calls.map((c) => c[0])).toEqual(['paywall', 'today']);
  });

  it('NEGATIVE: outside a first run nothing is reported', async () => {
    const viewed = vi.spyOn(firstRunFunnel, 'viewed');
    const completed = vi.spyOn(firstRunFunnel, 'completed');
    renderAt(ONBOARDING);
    await leave();
    expect(viewed).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();
  });
});
