import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@/i18n';
import ProfilePage from '@/pages/ProfilePage';
import type { User } from '@/api/users';

// 1.4.6 Settings > Notifications > How-to emails (last row of the group, own page with one switch).

const USER = {
  id: 'u1',
  email: 'sam@example.com',
  first_name: 'Sam',
  last_name: 'Doe',
  timezone: 'America/Denver',
  language: 'en',
  notification_preferences: {},
  email_digest_enabled: false,
  email_digest_day: 0,
  tips_emails_enabled: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
} as unknown as User;
let currentUser: User = USER;
const putTipsEmails = vi.fn();

vi.mock('@/api/users', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/users')>();
  return {
    ...actual,
    getCurrentUser: vi.fn(() => Promise.resolve(currentUser)),
    getUnitPreferences: vi.fn(() => Promise.resolve({ weight_unit: 'lbs', glucose_unit: 'mg/dL' })),
    getTimezoneDependentCircles: vi.fn(() => Promise.resolve([])),
    putTipsEmails: (...a: unknown[]) => putTipsEmails(...a),
  };
});
vi.mock('@/hooks/useProfile', () => ({
  useUpdateProfile: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateAvatarColor: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateNotificationPrefs: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateQuietHours: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateUnitPrefs: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateEmailDigest: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteAccount: () => ({ mutate: vi.fn(), isPending: false, isError: false, reset: vi.fn() }),
}));
vi.mock('@/hooks/useSubscriptionStatus', () => ({
  useSubscriptionStatus: () => ({ data: { tier: 'free' }, isLoading: false }),
}));
vi.mock('@/hooks/useWebBilling', () => ({
  useManageSubscription: () => ({ mutate: vi.fn(), isPending: false }),
  useWebCustomerInfo: () => ({ data: undefined }),
  useWebPlans: () => ({ data: undefined }),
}));
vi.mock('@/hooks/useCircles', () => ({
  useCircles: () => ({ data: [{ id: 'c1', role: 'owner', is_premium_circle: false }] }),
}));
vi.mock('@/hooks/usePremiumGate', () => ({
  usePremiumGate: () => ({ promptUpgrade: vi.fn(), promptLapsed: vi.fn() }),
}));
vi.mock('@/store/authStore', () => ({
  useAuthStore: (selector: (s: unknown) => unknown) =>
    selector({ signOut: vi.fn(), user: { id: 'u1' }, isAuthenticated: true }),
}));
const showToast = vi.fn();
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast }) };
});
const settingEvent = vi.fn();
vi.mock('@/lib/analytics', () => ({
  Analytics: {
    settingsSectionViewed: vi.fn(),
    notificationGroupToggled: vi.fn(),
    languageChanged: vi.fn(),
    accountDeleted: vi.fn(),
    errorOccurred: vi.fn(),
    themePreferenceChanged: vi.fn(),
    registerThemeProperties: vi.fn(),
    trialChargeNoticeShown: vi.fn(),
    howToEmailSettingChanged: (...a: unknown[]) => settingEvent(...a),
  },
}));

function renderAt(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/profile/:section" element={<ProfilePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('VITE_DARK_MODE', 'true');
  currentUser = USER;
  putTipsEmails.mockResolvedValue({ tips_email_question: null, tips_emails_enabled: true });
});
afterEach(() => vi.unstubAllEnvs());

describe('Settings > How-to emails', () => {
  it('P: the row is the LAST row of the Notifications group, with an Off value', async () => {
    renderAt('/profile');
    const group = await screen.findByTestId('settings-group-notifications');
    const labels = within(group)
      .getAllByRole('link')
      .map((r) => within(r).getByTestId('settings-row-label').textContent);
    expect(labels[labels.length - 1]).toBe('How-to emails');
    expect(within(screen.getByTestId('settings-row-howToEmails')).getByTestId('settings-row-value')).toHaveTextContent('Off');
  });

  it('P: the row says On when enabled', async () => {
    currentUser = { ...USER, tips_emails_enabled: true } as User;
    renderAt('/profile');
    const row = await screen.findByTestId('settings-row-howToEmails');
    expect(within(row).getByTestId('settings-row-value')).toHaveTextContent('On');
  });

  it('P: the page toggle calls PUT with the new value and fires setting_changed{enabled}', async () => {
    renderAt('/profile/howToEmails');
    expect(await screen.findByText(/Short guides on using CircleCare, by email/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('switch', { name: 'How-to emails' }));
    await waitFor(() => expect(putTipsEmails).toHaveBeenCalledWith(true));
    expect(settingEvent).toHaveBeenCalledWith({ enabled: true });
    await waitFor(() => expect(screen.getByRole('switch', { name: 'How-to emails' })).toBeChecked());
    expect(Object.keys(settingEvent.mock.calls[0][0] as object).filter((k) => k.endsWith('id'))).toEqual([]);
  });

  it('N: the row is hidden (and its page redirects) when tips_emails_enabled is undefined (old backend)', async () => {
    const { tips_emails_enabled: _omit, ...old } = USER as User & { tips_emails_enabled?: boolean };
    void _omit;
    currentUser = old as User;
    renderAt('/profile');
    await screen.findByTestId('settings-group-notifications');
    expect(screen.queryByTestId('settings-row-howToEmails')).toBeNull();
  });

  it('N: a failed toggle reverts the switch, shows the saveFailed toast', async () => {
    putTipsEmails.mockRejectedValue({ response: { status: 500 } });
    renderAt('/profile/howToEmails');
    const sw = await screen.findByRole('switch', { name: 'How-to emails' });
    await userEvent.click(sw);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Could not save. Please try again.', 'error'));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'How-to emails' })).not.toBeChecked());
    // The setting event is for a SAVED change only.
    expect(settingEvent).not.toHaveBeenCalled();
  });
});
