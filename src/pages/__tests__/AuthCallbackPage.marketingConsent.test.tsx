import { render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@/i18n';
import AuthCallbackPage from '@/pages/AuthCallbackPage';
import { apiClient } from '@/lib/api';
import { setEmailPreferencesIntent, clearEmailPreferences } from '@/lib/emailPreferencesSync';
import {
  __resetAnalyticsConsentCache,
} from '@/lib/analyticsConsent';
import { tokenAccessor } from '@/lib/tokenAccessor';
import { useAuthStore } from '@/store/authStore';
import { supabase } from '@/lib/supabase';
import { PKCE_VERIFIER_KEY } from '@/lib/pkceVerifierStorage';

/**
 * THE OAUTH HALF OF THE CONSENT MOMENT.
 *
 * Most signups are Google/Apple, and those leave the page entirely: the
 * checkbox state cannot survive the provider round-trip. SignUpPage parks the
 * answer in sessionStorage (lib/pendingAnalyticsConsent) exactly the way it
 * already parks the Terms acceptance, and this page is where it becomes a
 * recorded decision — but ONLY on a completed sign-in, and ONLY when an answer
 * was actually parked (an OAuth LOGIN parks nothing and must record nothing).
 */

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

const order: string[] = [];
const identifyUser = vi.fn(() => void order.push('identify'));
const initAnalytics = vi.fn(() => void order.push('init'));
vi.mock('@/lib/posthog', () => ({
  identifyUser: (...a: unknown[]) => identifyUser(...(a as [])),
  initAnalytics: (...a: unknown[]) => initAnalytics(...(a as [])),
  disableAnalytics: vi.fn(),
  resetAnalytics: vi.fn(),
  captureException: vi.fn(),
}));

const mockedPost = vi.mocked(apiClient.post);

/** The store's real `signIn`, restored before every test (one test wraps it). */
const REAL_SIGN_IN = useAuthStore.getState().signIn;

/** A provider sign-in that CREATED the account (backend `is_new_user: true`). */
const sessionEnvelope = {
  success: true,
  data: {
    session: { access_token: 'exchanged-access', expires_at: 1234567890 },
    user: { id: 'user-1', email: 'pat@example.com', first_name: 'Pat', last_name: 'Rivera' },
    is_new_user: true,
  },
};

/** The same exchange for an account that already existed. */
const returningEnvelope = {
  ...sessionEnvelope,
  data: { ...sessionEnvelope.data, is_new_user: false },
};

/** A backend that predates the flag: the field is simply absent. */
const legacyEnvelope = {
  ...sessionEnvelope,
  data: {
    session: sessionEnvelope.data.session,
    user: sessionEnvelope.data.user,
  },
};


/** Route the exchange to `envelope`; every other POST (consent endpoints) succeeds. */
function routeExchange(envelope: unknown): void {
  mockedPost.mockImplementation(((url: string) =>
    Promise.resolve(url === '/auth/oauth-session' ? envelope : { success: true })) as never);
}

/** Let `signIn`'s fire-and-forget flush and reconcile settle before asserting absence. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function renderCallback() {
  return render(
    <MemoryRouter initialEntries={['/auth/callback']}>
      <AuthCallbackPage />
    </MemoryRouter>
  );
}

/** A PKCE provider return for a handshake this tab started (verifier parked). */
function withTokens(): void {
  sessionStorage.setItem(PKCE_VERIFIER_KEY, 'parked-verifier');
  window.history.replaceState(null, '', '/auth/callback?code=oauth-code');
  vi.mocked(supabase.auth.exchangeCodeForSession).mockResolvedValueOnce({
    data: {
      session: { access_token: 'oauth-access', refresh_token: 'oauth-refresh', token_type: 'bearer', expires_in: 3600 },
      user: { id: 'user-1' },
    },
    error: null,
  } as never);
}


const put = vi.mocked(apiClient.put);
const prefsPuts = (): unknown[] => put.mock.calls.map((c) => c[1]);

beforeEach(() => {
  mockNavigate.mockReset();
  mockedPost.mockReset();
  put.mockReset();
  put.mockResolvedValue({ data: { signup_region: 'europe', marketing_consent: true } } as never);
  vi.mocked(supabase.auth.exchangeCodeForSession).mockReset();
  tokenAccessor.clear();
  localStorage.clear();
  sessionStorage.clear();
  clearEmailPreferences();
  __resetAnalyticsConsentCache();
  useAuthStore.setState({ signIn: REAL_SIGN_IN });
});

describe('OAuth sign-up marketing consent hand-off', () => {
  it('P: a NEW account with a parked Europe answer sends it once, after sign-in', async () => {
    setEmailPreferencesIntent({ region: 'europe', consent: true, path: 'google' });
    withTokens();
    routeExchange(sessionEnvelope);
    renderCallback();
    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(prefsPuts()).toEqual([{ signup_region: 'europe', marketing_consent: true }]);
    expect(sessionStorage.getItem('cc_email_prefs_intent')).toBeNull();
  });

  it('N: a RETURNING user who tapped "Sign up with Google" sends nothing and the parked answer is cleared', async () => {
    setEmailPreferencesIntent({ region: 'europe', consent: true, path: 'google' });
    withTokens();
    routeExchange(returningEnvelope);
    renderCallback();
    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    await settle();
    expect(put).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('cc_email_prefs_intent')).toBeNull();
  });

  it('N: an OAuth LOGIN that parked nothing sends nothing, even for a new-account flag from an older backend', async () => {
    withTokens();
    routeExchange(legacyEnvelope);
    renderCallback();
    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    await settle();
    expect(put).not.toHaveBeenCalled();
  });

  it('N: a backend that predates the new-account flag is read as returning: nothing sent', async () => {
    setEmailPreferencesIntent({ region: 'europe', consent: true, path: 'apple' });
    withTokens();
    routeExchange(legacyEnvelope);
    renderCallback();
    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    await settle();
    expect(put).not.toHaveBeenCalled();
  });
});
