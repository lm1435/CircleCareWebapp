import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import '@/i18n';
import SignUpPage from '@/pages/SignUpPage';
import { clearFirstRun, setFirstRunDraft, setFirstRunItem } from '@/lib/firstRunDraft';
import { apiClient } from '@/lib/api';
import { supabase } from '@/lib/supabase';
import { getAnalyticsConsentState, hasAnsweredAnalyticsConsent, __resetAnalyticsConsentCache } from '@/lib/analyticsConsent';
import { consumePendingAnalyticsConsent } from '@/lib/pendingAnalyticsConsent';
import { consumePendingTermsConsent } from '@/lib/pendingTermsConsent';

/**
 * USAGE DATA AT SIGN-UP, 1.4.6 (contract decision 4): there is NO usage-data box on the sign-up pages any more.
 * Until the person is asked (Profile > Privacy), it counts as NOT agreed, recorded exactly as the old unticked box
 * recorded it: DECLINED, never "unasked", only once an account provably exists; OAuth parks FALSE across the
 * redirect; a handshake that never starts leaves nothing parked.
 */

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

const identifyUser = vi.fn();
const initAnalytics = vi.fn();
vi.mock('@/lib/posthog', () => ({
  identifyUser: (...a: unknown[]) => identifyUser(...a),
  initAnalytics: (...a: unknown[]) => initAnalytics(...a),
  disableAnalytics: vi.fn(),
  resetAnalytics: vi.fn(),
  captureException: vi.fn(),
  capture: vi.fn(),
}));

const mockedPost = vi.mocked(apiClient.post);

const SIGNUP_OK = {
  success: true,
  data: {
    user: { id: 'new-user-1', email: 'pat@example.com', first_name: 'Pat', last_name: 'Rivera' },
    message: 'Please check your email for a verification code.',
  },
};


function renderSignUp() {
  return render(
    <MemoryRouter initialEntries={['/signup']}>
      <SignUpPage />
    </MemoryRouter>
  );
}

const termsCheckbox = () => screen.getByRole('checkbox', { name: /^I am 18 or older/ });

async function emailSignUp(user: ReturnType<typeof userEvent.setup>) {
  await user.click(termsCheckbox());
  await user.click(screen.getByTestId('fr-account-email'));
  await user.type(screen.getByLabelText(/^First Name/), 'Pat');
  await user.type(screen.getByLabelText(/^Email/), 'pat@example.com');
  await user.type(screen.getByLabelText(/^Password/), 'Secret#123');
  await user.click(screen.getByRole('button', { name: 'Create account' }));
}

beforeEach(() => {
  clearFirstRun();
  setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
  setFirstRunItem(null);
  mockNavigate.mockReset();
  mockedPost.mockReset();
  identifyUser.mockReset();
  initAnalytics.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  __resetAnalyticsConsentCache();
  // The draft is in sessionStorage: put it back after the clear.
  setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
  setFirstRunItem(null);
});

describe('no usage-data box (1.4.6)', () => {
  it('N: the account page and the email form have no usage-data checkbox', async () => {
    const user = userEvent.setup();
    renderSignUp();
    expect(screen.queryByRole('checkbox', { name: /^Share usage data/ })).not.toBeInTheDocument();
    await user.click(termsCheckbox());
    await user.click(screen.getByTestId('fr-account-email'));
    expect(screen.queryByRole('checkbox', { name: /^Share usage data/ })).not.toBeInTheDocument();
  });
});

describe('email/password signup records "not agreed"', () => {
  it('P: a created account records DECLINED, not "unasked", and starts no analytics', async () => {
    const user = userEvent.setup();
    mockedPost.mockResolvedValue(SIGNUP_OK as never);
    renderSignUp();
    await emailSignUp(user);
    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    expect(getAnalyticsConsentState()).toBe('declined');
    expect(hasAnsweredAnalyticsConsent()).toBe(true);
    expect(initAnalytics).not.toHaveBeenCalled();
    expect(identifyUser).not.toHaveBeenCalled();
  });

  it('N: a failed signup records NOTHING (no account)', async () => {
    const user = userEvent.setup();
    mockedPost.mockRejectedValue(new Error('boom'));
    renderSignUp();
    await emailSignUp(user);
    await screen.findByRole('alert');
    expect(getAnalyticsConsentState()).toBe('unasked');
    expect(hasAnsweredAnalyticsConsent()).toBe(false);
  });
});

describe('OAuth signup carries "not agreed" across the redirect', () => {
  beforeEach(() => {
    vi.mocked(supabase.auth.signInWithOAuth).mockClear();
    vi.mocked(supabase.auth.signInWithOAuth).mockResolvedValue({
      data: { provider: 'google', url: 'https://provider.example' },
      error: null,
    } as never);
  });

  it('P: parks FALSE and Terms, records nothing locally yet', async () => {
    const user = userEvent.setup();
    renderSignUp();
    await user.click(termsCheckbox());
    await user.click(screen.getByRole('button', { name: /Continue with Apple/ }));
    await waitFor(() => expect(supabase.auth.signInWithOAuth).toHaveBeenCalled());
    expect(getAnalyticsConsentState()).toBe('unasked');
    expect(consumePendingAnalyticsConsent()).toBe(false);
    expect(consumePendingTermsConsent()).toBe(true);
  });

  it('N: parks nothing when the Terms box is not ticked', async () => {
    const user = userEvent.setup();
    renderSignUp();
    await user.click(screen.getByRole('button', { name: /Continue with Google/ }));
    expect(supabase.auth.signInWithOAuth).not.toHaveBeenCalled();
    expect(consumePendingAnalyticsConsent()).toBeNull();
    expect(consumePendingTermsConsent()).toBe(false);
  });

  it('N: a handshake that returns an error leaves nothing parked', async () => {
    vi.mocked(supabase.auth.signInWithOAuth).mockResolvedValue({
      data: { provider: 'google', url: null },
      error: { message: 'network' },
    } as never);
    const user = userEvent.setup();
    renderSignUp();
    await user.click(termsCheckbox());
    await user.click(screen.getByRole('button', { name: /Continue with Google/ }));
    await screen.findByRole('alert');
    expect(consumePendingAnalyticsConsent()).toBeNull();
    expect(consumePendingTermsConsent()).toBe(false);
  });

  it('N: a handshake that throws leaves nothing parked', async () => {
    vi.mocked(supabase.auth.signInWithOAuth).mockRejectedValue(new Error('offline'));
    const user = userEvent.setup();
    renderSignUp();
    await user.click(termsCheckbox());
    await user.click(screen.getByRole('button', { name: /Continue with Google/ }));
    await screen.findByRole('alert');
    expect(consumePendingAnalyticsConsent()).toBeNull();
    expect(consumePendingTermsConsent()).toBe(false);
  });
});
