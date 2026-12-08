import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createHash } from 'node:crypto';
import i18n from '@/i18n';
import { ToastProvider } from '@/components/ui';
import type { PaywallCircle } from '@/hooks/usePaywallCircle';

/**
 * THE IN-APP UPGRADE PAGE IS FROZEN (1.4.6 build 6: the warm paywall is ONBOARDING only). The snapshot was recorded
 * from the code BEFORE that change: every non-onboarding context keeps the same words and the same markup. Do not
 * update it unless the owner asked for the upgrade page to change. Mobile twin: PlanSelectionInAppFrozen.
 */

const heroCircle: { current: PaywallCircle } = {
  current: { recipientName: null, avatars: [], more: 0 },
};
vi.mock('@/hooks/usePaywallCircle', () => ({
  usePaywallCircle: () => heroCircle.current,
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
const MONTHLY = plan({ identifier: '$rc_monthly', formattedPrice: '$6.99', priceMicros: 6_990_000 });

function setPlans(annual: Record<string, unknown> | null, monthly: Record<string, unknown> | null = MONTHLY): void {
  mockedPlans.mockReturnValue({ data: { annual, monthly }, isLoading: false, isError: false });
}

function renderAt(state: unknown): ReturnType<typeof render> {
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/upgrade', state }]}>
      <ToastProvider>
        <Routes>
          <Route path="/upgrade" element={<UpgradePage />} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>
  );
}

const realResolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
beforeEach(() => {
  Intl.DateTimeFormat.prototype.resolvedOptions = function resolvedOptions(this: Intl.DateTimeFormat) {
    return { ...realResolvedOptions.call(this), timeZone: 'America/New_York' };
  };
  vi.clearAllMocks();
  window.sessionStorage.clear();
  heroCircle.current = { recipientName: null, avatars: [], more: 0 };
  (useSubscriptionStatus as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ data: { tier: 'free' } });
  setPlans(plan());
  (usePurchasePlan as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ mutate: vi.fn(), isPending: false });
  (useManageSubscription as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ mutate: vi.fn(), isPending: false });
});
afterEach(async () => {
  Intl.DateTimeFormat.prototype.resolvedOptions = realResolvedOptions;
  await i18n.changeLanguage('en');
});

const fingerprint = (el: HTMLElement) => ({
  words: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
  markup: createHash('sha1')
    .update(el.innerHTML.replace(/(id|aria-controls|aria-describedby|aria-labelledby)="[^"]*(?::r|_r_)[^"]*"/g, '$1=""'))
    .digest('hex'),
});

describe('in-app upgrade page: unchanged by the warm onboarding paywall', () => {
  it.each(['general', 'feature', 'capacity', 'invite_cap', 'shifts', 'earned_meds', 'earned_invite'])(
    '%s: same words and markup, closed and with everything included open',
    async (context) => {
      heroCircle.current = { recipientName: 'Mom', avatars: [], more: 0 };
      const r = renderAt({ paywallContext: context });
      expect(fingerprint(r.container)).toMatchSnapshot('closed');
      await userEvent.click(screen.getByRole('button', { name: 'See everything included' }));
      expect(fingerprint(r.container)).toMatchSnapshot('everything included');
      expect(document.querySelector('.cc-warm')).toBeNull();
    }
  );
});
