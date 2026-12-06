import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '@/i18n';
import { ToastProvider } from '@/components/ui';
import type { PaywallCircle } from '@/hooks/usePaywallCircle';

/**
 * PAYWALL DESIGN A, "YOUR CIRCLE" (1.4.4 build 18; docs/mocks-144/paywall). The hero of real members, the
 * recipient's name in the generic headlines, the one price line with its Save tag, the feature
 * cards and the unchanged footer. Positive (P*) and negative (N*) cases.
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
import { Analytics } from '@/lib/analytics';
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

const person = (id: string, name: string, colorKey: string | null = null) => ({ id, name, colorKey });
const FIVE: PaywallCircle = {
  recipientName: 'Mom',
  avatars: [person('u1', 'Maria Lopez', 'moss'), person('u2', 'Jorge Lopez', 'berry'), person('u3', 'Ana Ruiz')],
  more: 2,
};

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

const h1 = (): HTMLElement => screen.getByRole('heading', { level: 1 });

describe('paywall hero (design A)', () => {
  it('P_hero_draws_the_real_members_max_three_then_plus_n', () => {
    heroCircle.current = FIVE;
    renderAt({ paywallContext: 'general' });
    const hero = screen.getByTestId('paywall-hero');
    const avatars = within(hero).getAllByTestId('paywall-hero-avatar');
    expect(avatars).toHaveLength(3);
    expect(avatars.map((a) => a.textContent)).toEqual(['M', 'J', 'A']);
    expect(within(hero).getByTestId('paywall-hero-more')).toHaveTextContent(/^\+2$/);
    expect(within(hero).getByTestId('paywall-hero-ring').className).toContain('border-dashed');
    // Decorative: the people are not announced, and no member name is in the accessible tree.
    expect(hero).toHaveAttribute('aria-hidden', 'true');
    expect(hero.textContent).not.toMatch(/Maria|Jorge|Ana/);
  });

  it('P_saved_member_colours_paint_the_avatars', () => {
    heroCircle.current = FIVE;
    renderAt({ paywallContext: 'general' });
    const [m] = screen.getAllByTestId('paywall-hero-avatar');
    expect((m.firstElementChild as HTMLElement).style.backgroundImage).toContain('var(--color-avatar-moss)');
  });

  it('N_no_plus_chip_when_three_or_fewer', () => {
    heroCircle.current = { recipientName: 'Mom', avatars: FIVE.avatars.slice(0, 2), more: 0 };
    renderAt({ paywallContext: 'general' });
    expect(screen.getAllByTestId('paywall-hero-avatar')).toHaveLength(2);
    expect(screen.queryByTestId('paywall-hero-more')).toBeNull();
  });

  it('N_no_circle_or_no_members_shows_the_logo_alone_with_no_ring_and_no_fake_avatars', () => {
    renderAt({ paywallContext: 'onboarding' });
    const hero = screen.getByTestId('paywall-hero');
    expect(within(hero).queryAllByTestId('paywall-hero-avatar')).toHaveLength(0);
    expect(within(hero).queryByTestId('paywall-hero-ring')).toBeNull();
    expect(within(hero).queryByTestId('paywall-hero-more')).toBeNull();
    expect(hero.querySelectorAll('img[data-paywall-logo]')).toHaveLength(2);
  });

  it('P_close_button_stays_and_closes', async () => {
    heroCircle.current = FIVE;
    const user = userEvent.setup();
    renderAt({ paywallContext: 'general' });
    await user.click(screen.getByTestId('upgrade-close'));
    expect(await screen.findByText('elsewhere')).toBeInTheDocument();
    expect(Analytics.paywallDismissed).toHaveBeenCalledWith('general', expect.objectContaining({ method: 'close' }), undefined);
  });
});

describe('named headline (design A)', () => {
  it.each(['general', 'feature'] as const)('P_%s_names_the_person_cared_for', (ctx) => {
    heroCircle.current = FIVE;
    renderAt({ paywallContext: ctx });
    expect(h1()).toHaveTextContent(/^Bring everyone into Mom's care\.$/);
  });

  it('P_apostrophes_in_the_name_render_literally_not_escaped', () => {
    heroCircle.current = { ...FIVE, recipientName: "Pat O'Brien & Co" };
    renderAt({ paywallContext: 'general' });
    expect(h1().textContent).toBe("Bring everyone into Pat O'Brien & Co's care.");
  });

  it('P_spanish_named_headline', async () => {
    await i18n.changeLanguage('es');
    heroCircle.current = FIVE;
    renderAt({ paywallContext: 'feature' });
    expect(h1().textContent).toBe('Suma a todos al cuidado de Mom.');
  });

  it.each([
    ['general', 'Unlock the full experience.'],
    ['feature', 'Get more from CircleCare.'],
  ] as const)('N_%s_falls_back_to_its_own_headline_without_a_name', (ctx, text) => {
    // usePaywallCircle returns no name for self-care, for a viewer who IS the recipient and for a
    // blank name (unit-tested in usePaywallCircle.test.ts); the page then keeps the context headline.
    heroCircle.current = { ...FIVE, recipientName: null };
    renderAt({ paywallContext: ctx });
    expect(h1().textContent).toBe(text);
  });

  it.each([true, false])('P_shifts_keeps_the_shifts_title_with_or_without_a_name (name known: %s)', (named) => {
    heroCircle.current = named ? FIVE : { ...FIVE, recipientName: null };
    renderAt({ paywallContext: 'shifts' });
    expect(h1().textContent).toBe('Share the care, shift by shift');
    expect(h1().textContent).not.toMatch(/Mom/);
  });

  it.each([
    ['capacity', 'More people, better care.'],
    ['invite_cap', 'More people, better care.'],
    ['earned_meds', "You're keeping on track."],
    ['earned_invite', 'Your circle is growing.'],
    ['onboarding', 'Share the care with everyone who helps.'],
  ] as const)('N_%s_keeps_its_headline_even_when_the_name_is_known', (ctx, text) => {
    heroCircle.current = FIVE;
    renderAt({ paywallContext: ctx });
    expect(h1().textContent).toBe(text);
    expect(h1().textContent).not.toMatch(/Mom/);
  });
});

describe('price line (design A)', () => {
  it('P_annual_one_line_billed_price_per_month_and_save_tag_from_the_plans', () => {
    renderAt({ paywallContext: 'general' });
    const line = screen.getByTestId('plan-price-card');
    expect(line.querySelector('[data-price]')).toHaveTextContent(/^\$59\.99$/);
    expect(line).toHaveTextContent('/year');
    expect(within(line).getByTestId('plan-per-month')).toHaveTextContent('· $5.00/mo');
    const tag = within(line).getByTestId('plan-save-tag');
    expect(tag).toHaveTextContent(/^Save 28%$/);
    expect(tag.className).toContain('text-moss-deep');
    // The billed amount is the largest price text.
    expect(line.querySelector('[data-price]')?.className).toContain('text-xl');
    expect(within(line).getByTestId('plan-per-month').className).not.toContain('text-xl');
  });

  it('P_the_numbers_follow_the_store_data', () => {
    setPlans(plan({ formattedPrice: '$48.00', priceMicros: 48_000_000 }), plan({ identifier: '$rc_monthly', formattedPrice: '$8.00', priceMicros: 8_000_000 }));
    renderAt({ paywallContext: 'general' });
    // 48 vs 96 → 50%; 48/12 → $4.00
    expect(screen.getByTestId('plan-save-tag')).toHaveTextContent('Save 50%');
    expect(screen.getByTestId('plan-per-month')).toHaveTextContent('$4.00/mo');
  });

  it('N_monthly_shows_price_per_month_only_no_tag_no_per_month', async () => {
    const user = userEvent.setup();
    renderAt({ paywallContext: 'general' });
    await user.click(screen.getByRole('button', { name: /^Monthly/ }));
    const line = screen.getByTestId('plan-price-card');
    expect(line.querySelector('[data-price]')).toHaveTextContent(/^\$6\.99$/);
    expect(line).toHaveTextContent('/month');
    expect(within(line).queryByTestId('plan-save-tag')).toBeNull();
    expect(within(line).queryByTestId('plan-per-month')).toBeNull();
  });

  it('N_no_save_tag_when_annual_is_not_cheaper', () => {
    setPlans(plan({ priceMicros: 90_000_000, formattedPrice: '$90.00' }));
    renderAt({ paywallContext: 'general' });
    expect(screen.queryByTestId('plan-save-tag')).toBeNull();
    expect(screen.getByTestId('plan-price-card')).not.toHaveTextContent(/%/);
  });

  it('N_no_trial_wording_when_no_trial_is_shown', () => {
    setPlans(plan({ hasFreeTrial: false }));
    const { container } = renderAt({ paywallContext: 'general' });
    expect(container.textContent).not.toMatch(/free trial|days free|week free|then billed/i);
    expect(screen.getByRole('button', { name: 'Subscribe: $59.99/yr' })).toBeInTheDocument();
  });

  it('N_no_billing_line_even_with_a_trial_the_button_and_terms_carry_it', () => {
    setPlans(plan({ hasFreeTrial: true, trialPeriod: { number: 7, unit: 'day' } }));
    renderAt({ paywallContext: 'general' });
    expect(screen.getByTestId('plan-price-card')).not.toHaveTextContent(/free|billed/i);
    expect(screen.getByRole('button', { name: 'Start 7-day free trial' })).toBeInTheDocument();
    expect(screen.getByTestId('upgrade-terms')).toHaveTextContent(/^7 days free, then \$59\.99 per year/);
  });
});

describe('feature cards and footer (design A)', () => {
  it('P_three_feature_cards_each_with_its_moss_line_icon', () => {
    const { container } = renderAt({ paywallContext: 'general' });
    const items = within(container.querySelector('[data-reasons]') as HTMLElement).getAllByRole('listitem');
    expect(items.map((li) => li.getAttribute('data-benefit'))).toEqual(['caregivers', 'shifts', 'circles']);
    for (const li of items) {
      expect(li.querySelectorAll('svg')).toHaveLength(1);
      expect(li.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    }
    expect(screen.getByRole('button', { name: 'See everything included' })).toBeInTheDocument();
  });

  it('P_footer_has_cta_centred_renewal_line_and_terms_privacy', () => {
    renderAt({ paywallContext: 'general' });
    const footer = screen.getByTestId('upgrade-footer');
    expect(within(footer).getByRole('button', { name: 'Subscribe: $59.99/yr' })).toBeInTheDocument();
    const terms = within(footer).getByTestId('upgrade-terms');
    expect(terms).toHaveTextContent('$59.99 per year. Renews every year until you cancel in your account settings.');
    expect(terms).toHaveClass('text-center');
    expect(within(footer).getByRole('link', { name: 'Terms' })).toBeInTheDocument();
    expect(within(footer).getByRole('link', { name: 'Privacy' })).toBeInTheDocument();
    expect(within(footer).queryByRole('button', { name: /Continue with free plan/i })).toBeNull();
  });

  it('P_onboarding_free_plan_is_a_card_in_the_page_not_in_the_footer', () => {
    renderAt({ paywallContext: 'onboarding' });
    expect(within(screen.getByTestId('upgrade-footer')).queryByRole('button', { name: /Continue with free plan/i })).toBeNull();
    const free = screen.getByTestId('upgrade-free-card');
    expect(free).toHaveTextContent(/Continue with free plan/i);
    // The second line wraps instead of being clipped off a phone's edges (Button is nowrap by default; the `!` wins over it).
    expect(free.className.split(/\s+/)).toContain('whitespace-normal!');
  });
});

describe('analytics (design A)', () => {
  it('P_viewed_reports_has_member_avatars_true_when_the_hero_drew_members', () => {
    heroCircle.current = FIVE;
    renderAt({ paywallContext: 'general' });
    expect(Analytics.planSelectionViewed).toHaveBeenCalledTimes(1);
    expect(Analytics.planSelectionViewed).toHaveBeenCalledWith('general', expect.objectContaining({ hasMemberAvatars: true }));
  });

  it('N_viewed_reports_has_member_avatars_false_without_members', () => {
    heroCircle.current = { recipientName: 'Mom', avatars: [], more: 0 };
    renderAt({ paywallContext: 'general' });
    expect(Analytics.planSelectionViewed).toHaveBeenCalledWith('general', expect.objectContaining({ hasMemberAvatars: false }));
  });

  it('P_existing_events_still_fire_plan_change_details_cta', async () => {
    heroCircle.current = FIVE;
    const user = userEvent.setup();
    renderAt({ paywallContext: 'feature' });
    await user.click(screen.getByRole('button', { name: /^Monthly/ }));
    await user.click(screen.getByRole('button', { name: 'See everything included' }));
    await user.click(screen.getByRole('button', { name: 'Subscribe: $6.99/mo' }));
    expect(Analytics.planSelectionPlanChanged).toHaveBeenCalledWith('monthly', 'feature');
    expect(Analytics.planSelectionDetailsToggled).toHaveBeenCalledWith(true, 'feature', expect.any(Number));
    expect(Analytics.planSelectionCtaTapped).toHaveBeenCalledWith(expect.objectContaining({ plan: 'monthly', paywallContext: 'feature' }));
    // Never a name in any payload.
    const all = Object.values(Analytics).flatMap((fn) => (fn as ReturnType<typeof vi.fn>).mock.calls);
    expect(JSON.stringify(all)).not.toMatch(/Mom|Maria|Jorge|Ana/);
  });
});
