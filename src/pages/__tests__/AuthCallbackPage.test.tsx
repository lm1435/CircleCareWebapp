import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@/i18n';
import AuthCallbackPage from '@/pages/AuthCallbackPage';
import { apiClient } from '@/lib/api';
import { setPendingInviteCode } from '@/lib/pendingInviteCode';
import { setPendingAuthMethod } from '@/lib/pendingAuthMethod';
import { newAccountAskFor, resetNewAccountAskForTests } from '@/lib/newAccountAsk';
import { setPendingTermsConsent } from '@/lib/pendingTermsConsent';
import { setPendingHealthConsent } from '@/lib/pendingHealthConsent';
import { setPendingAnalyticsConsent } from '@/lib/pendingAnalyticsConsent';
import { Analytics } from '@/lib/analytics';
import { tokenAccessor } from '@/lib/tokenAccessor';
import { useAuthStore } from '@/store/authStore';
import { supabase } from '@/lib/supabase';
import { PKCE_VERIFIER_KEY } from '@/lib/pkceVerifierStorage';

// Task 45b (page half) — AuthCallbackPage, PKCE flow (2026-10-01): a one-time
// `?code=` read from the URL, scrubbed via history.replaceState BEFORE any
// network call, traded for a session with the tab's parked verifier
// (`exchangeCodeForSession`), handed to POST /auth/oauth-session, and never
// written to any JS-readable storage.

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

const mockedPost = vi.mocked(apiClient.post);
const mockedExchange = vi.mocked(supabase.auth.exchangeCodeForSession);

/**
 * Simulate the provider return of a handshake THIS tab started: the verifier
 * auth-js parked at signInWithOAuth is in sessionStorage, the URL carries only
 * `?code=`, and the (mocked) PKCE exchange answers with a provider session.
 */
function arriveWithCode(
  code = 'oauth-code',
  tokens: { access_token: string; refresh_token: string } = {
    access_token: 'oauth-access',
    refresh_token: 'oauth-refresh',
  }
): void {
  sessionStorage.setItem(PKCE_VERIFIER_KEY, 'parked-verifier');
  window.history.replaceState(null, '', `/auth/callback?code=${code}`);
  mockedExchange.mockResolvedValueOnce({
    data: { session: { ...tokens, token_type: 'bearer', expires_in: 3600 }, user: { id: 'user-1' } },
    error: null,
  } as never);
}

const sessionEnvelope = {
  success: true,
  data: {
    session: { access_token: 'exchanged-access', expires_at: 1234567890 },
    user: { id: 'user-1', email: 'pat@example.com', first_name: 'Pat', last_name: 'Rivera' },
  },
};

function renderCallback() {
  return render(
    <MemoryRouter initialEntries={['/auth/callback']}>
      <AuthCallbackPage />
    </MemoryRouter>
  );
}

describe('AuthCallbackPage', () => {
  beforeEach(() => {
    resetNewAccountAskForTests();
    mockNavigate.mockReset();
    mockedPost.mockReset();
    mockedExchange.mockReset();
    tokenAccessor.clear();
    localStorage.clear();
    sessionStorage.clear();
    useAuthStore.setState({ user: null, isAuthenticated: false, isBootstrapping: false });
    window.history.replaceState(null, '', '/auth/callback');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('scrubs the code from the URL BEFORE any network call, redeems it, hands off, and navigates', async () => {
    arriveWithCode();
    const replaceStateSpy = vi.spyOn(window.history, 'replaceState');
    mockedPost.mockResolvedValueOnce(sessionEnvelope as never);

    renderCallback();

    // Scrub happened synchronously on mount, before the code exchange. Scrubbed
    // to '/', never back to '/auth/callback' — the bare callback URL lingered
    // in browser history and re-opening it read as a failed sign-in.
    expect(replaceStateSpy).toHaveBeenCalledWith(null, '', '/');
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/');
    expect(window.location.href).not.toContain('code=');

    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/auth/oauth-session', {
        access_token: 'oauth-access',
        refresh_token: 'oauth-refresh',
        signup_source: 'web',
        signup_source_detail: {},
      })
    );
    // The code is redeemed exactly once, with the code from the URL, and the
    // scrub precedes BOTH network calls.
    expect(mockedExchange).toHaveBeenCalledTimes(1);
    expect(mockedExchange).toHaveBeenCalledWith('oauth-code');
    expect(replaceStateSpy.mock.invocationCallOrder[0]).toBeLessThan(
      mockedExchange.mock.invocationCallOrder[0]
    );
    expect(mockedExchange.mock.invocationCallOrder[0]).toBeLessThan(
      mockedPost.mock.invocationCallOrder[0]
    );

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/circles', { replace: true }));

    // Session established in memory only — tokens never persisted
    expect(tokenAccessor.getAuthToken()).toBe('exchanged-access');
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    // 1.4.6: only the no-personal-data landing flag `cc.signedInBefore` = '1' may persist; never a token.
    expect(Object.keys(localStorage)).toEqual(['cc.signedInBefore']);
    expect(localStorage.getItem('cc.signedInBefore')).toBe('1');
    expect(sessionStorage.length).toBe(0);
  });

  it('scrubs the URL strictly BEFORE any analytics event fires', async () => {
    const loginCompleted = vi.spyOn(Analytics, 'loginCompleted');
    arriveWithCode();
    const replaceStateSpy = vi.spyOn(window.history, 'replaceState');
    mockedPost.mockResolvedValueOnce(sessionEnvelope as never);

    renderCallback();

    await waitFor(() => expect(loginCompleted).toHaveBeenCalledTimes(1));

    // The token fragment was gone from the URL before login_completed could be
    // captured by analytics/session tooling.
    expect(replaceStateSpy.mock.invocationCallOrder[0]).toBeLessThan(
      loginCompleted.mock.invocationCallOrder[0]
    );
    expect(window.location.hash).toBe('');
  });

  it('fires login_completed with the persisted provider exactly once on a successful exchange', async () => {
    const loginCompleted = vi.spyOn(Analytics, 'loginCompleted');
    setPendingAuthMethod('google');
    arriveWithCode();
    mockedPost.mockResolvedValueOnce(sessionEnvelope as never);

    renderCallback();

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/circles', { replace: true }));
    expect(loginCompleted).toHaveBeenCalledTimes(1);
    expect(loginCompleted).toHaveBeenCalledWith('google');
    // Provider consumed — a later unrelated sign-in must not inherit it.
    expect(sessionStorage.getItem('cc_pending_auth_method')).toBeNull();
  });

  it('fires signup_completed (and NOT login_completed) when the sign-in created the account', async () => {
    const loginCompleted = vi.spyOn(Analytics, 'loginCompleted');
    const signupCompleted = vi.spyOn(Analytics, 'signupCompleted');
    setPendingAuthMethod('google');
    arriveWithCode();
    mockedPost.mockResolvedValueOnce({
      ...sessionEnvelope,
      data: { ...sessionEnvelope.data, is_new_user: true },
    } as never);

    renderCallback();

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/circles', { replace: true }));
    expect(signupCompleted).toHaveBeenCalledTimes(1);
    expect(signupCompleted).toHaveBeenCalledWith('google', { healthConsent: false });
    expect(loginCompleted).not.toHaveBeenCalled();
  });

  it('only an explicit is_new_user === true counts: a string, or no flag, stays login_completed', async () => {
    const loginCompleted = vi.spyOn(Analytics, 'loginCompleted');
    const signupCompleted = vi.spyOn(Analytics, 'signupCompleted');
    arriveWithCode();
    mockedPost.mockResolvedValueOnce({
      ...sessionEnvelope,
      data: { ...sessionEnvelope.data, is_new_user: 'true' },
    } as never);

    renderCallback();

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/circles', { replace: true }));
    expect(loginCompleted).toHaveBeenCalledTimes(1);
    expect(signupCompleted).not.toHaveBeenCalled();
  });

  it("falls back to the generic 'oauth' method when no provider was persisted", async () => {
    const loginCompleted = vi.spyOn(Analytics, 'loginCompleted');
    arriveWithCode();
    mockedPost.mockResolvedValueOnce(sessionEnvelope as never);

    renderCallback();

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/circles', { replace: true }));
    expect(loginCompleted).toHaveBeenCalledTimes(1);
    expect(loginCompleted).toHaveBeenCalledWith('oauth');
  });

  it('does NOT fire any completion event when the exchange fails', async () => {
    const loginCompleted = vi.spyOn(Analytics, 'loginCompleted');
    setPendingAuthMethod('apple');
    arriveWithCode();
    mockedPost.mockRejectedValueOnce({ success: false, error: { code: 'INVALID_TOKEN' } });

    renderCallback();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(loginCompleted).not.toHaveBeenCalled();
  });

  it('relays parked signup consent as termsAccepted: true and consumes it', async () => {
    // SignUpPage parks this before its OAuth redirect (checkbox state cannot
    // survive the full-page navigation).
    setPendingTermsConsent();
    arriveWithCode();
    mockedPost.mockResolvedValueOnce(sessionEnvelope as never);

    renderCallback();

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/circles', { replace: true }));
    expect(mockedPost).toHaveBeenCalledWith('/auth/oauth-session', {
      access_token: 'oauth-access',
      refresh_token: 'oauth-refresh',
      termsAccepted: true,
      signup_source: 'web',
      signup_source_detail: {},
    });
    // Consumed — a later, unrelated OAuth login must not inherit the consent flag.
    expect(sessionStorage.getItem('cc_pending_terms_consent')).toBeNull();
  });

  it('sends NO termsAccepted field when nothing was parked (LoginPage-initiated OAuth)', async () => {
    arriveWithCode();
    mockedPost.mockResolvedValueOnce(sessionEnvelope as never);

    renderCallback();

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/circles', { replace: true }));
    expect(mockedPost).toHaveBeenCalledWith('/auth/oauth-session', {
      access_token: 'oauth-access',
      refresh_token: 'oauth-refresh',
      signup_source: 'web',
      signup_source_detail: {},
    });
  });

  it('1.4.6 POSITIVE: relays a parked European health consent as healthDataConsent: true and consumes it', async () => {
    setPendingTermsConsent();
    setPendingHealthConsent();
    arriveWithCode();
    mockedPost.mockResolvedValueOnce(sessionEnvelope as never);

    renderCallback();

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/circles', { replace: true }));
    expect(mockedPost).toHaveBeenCalledWith(
      '/auth/oauth-session',
      expect.objectContaining({ termsAccepted: true, healthDataConsent: true })
    );
    expect(sessionStorage.getItem('cc_pending_health_consent')).toBeNull();
  });

  it('1.4.6 (Fable) NEGATIVE: the Login legal line never relays termsAccepted for a NEW account; it is asked on the first run instead', async () => {
    setPendingTermsConsent('login');
    setPendingAuthMethod('google');
    arriveWithCode();
    mockedPost.mockResolvedValueOnce({ ...sessionEnvelope, data: { ...sessionEnvelope.data, is_new_user: true } } as never);
    renderCallback();
    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    const body = mockedPost.mock.calls.find((c) => c[0] === '/auth/oauth-session')?.[1] as Record<string, unknown>;
    expect(body).not.toHaveProperty('termsAccepted');
    expect(mockedPost).not.toHaveBeenCalledWith('/auth/accept-terms', expect.anything());
    expect(newAccountAskFor('user-1')).toEqual({ userId: 'user-1', provider: 'google' });
    expect(sessionStorage.getItem('cc_pending_terms_consent')).toBeNull();
  });

  it('1.4.6 (Fable) POSITIVE: a RETURNING account through the Login line is unchanged: terms recorded (fills a NULL), never asked', async () => {
    setPendingTermsConsent('login');
    setPendingAuthMethod('google');
    arriveWithCode();
    mockedPost.mockResolvedValueOnce(sessionEnvelope as never).mockResolvedValue({ success: true } as never);
    renderCallback();
    await waitFor(() => expect(mockedPost).toHaveBeenCalledWith('/auth/accept-terms', {}));
    const body = mockedPost.mock.calls.find((c) => c[0] === '/auth/oauth-session')?.[1] as Record<string, unknown>;
    expect(body).not.toHaveProperty('termsAccepted');
    expect(newAccountAskFor('user-1')).toBeNull();
  });

  it('1.4.6 POSITIVE: the sign-up box (a real tick) still relays termsAccepted: true in the exchange', async () => {
    setPendingTermsConsent('signup');
    arriveWithCode();
    mockedPost.mockResolvedValueOnce(sessionEnvelope as never);
    renderCallback();
    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    expect(mockedPost).toHaveBeenCalledWith('/auth/oauth-session', expect.objectContaining({ termsAccepted: true }));
    expect(mockedPost).not.toHaveBeenCalledWith('/auth/accept-terms', expect.anything());
  });

  it('1.4.6 NEGATIVE: nothing parked (outside Europe, or a sign-in) sends no healthDataConsent field, never false', async () => {
    setPendingTermsConsent();
    arriveWithCode();
    mockedPost.mockResolvedValueOnce(sessionEnvelope as never);

    renderCallback();

    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    const body = mockedPost.mock.calls.find((c) => c[0] === '/auth/oauth-session')?.[1] as Record<string, unknown>;
    expect(body).not.toHaveProperty('healthDataConsent');
  });

  it('resumes a pending invite handoff: PEEKS the parked code (does not consume) and lands on /invite/CODE', async () => {
    setPendingInviteCode('ABC234');
    arriveWithCode();
    mockedPost.mockResolvedValueOnce(sessionEnvelope as never);

    renderCallback();

    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/invite/ABC234', { replace: true })
    );
    // WB1 regression: this page must NOT consume the code itself — it only
    // decides where to detour. InviteLandingPage's own effect consumes it
    // and auto-accepts; if this page cleared it first (the old bug), the
    // landing page would find nothing parked and auto-accept would never
    // arm, stranding the visitor on a card they have to tap manually.
    expect(sessionStorage.getItem('cc_pending_invite_code')).toBe('ABC234');
  });

  it('honours the parked return path (with its query string) and consumes it', async () => {
    sessionStorage.setItem('cc_pending_return_path', '/circles/c-1/calendar?eventId=ev-1&src=weekly_digest');
    arriveWithCode();
    mockedPost.mockResolvedValueOnce(sessionEnvelope as never);

    renderCallback();

    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith(
        '/circles/c-1/calendar?eventId=ev-1&src=weekly_digest',
        { replace: true }
      )
    );
    expect(sessionStorage.getItem('cc_pending_return_path')).toBeNull();
  });

  it.each(['//evil.example/x', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)'])(
    'ignores (and clears) an unsafe parked return path: %s',
    async (unsafe) => {
      sessionStorage.setItem('cc_pending_return_path', unsafe);
      arriveWithCode();
      mockedPost.mockResolvedValueOnce(sessionEnvelope as never);

      renderCallback();

      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/circles', { replace: true }));
      expect(sessionStorage.getItem('cc_pending_return_path')).toBeNull();
    }
  );

  it('the return path wins over a parked invite code', async () => {
    setPendingInviteCode('ABC234');
    sessionStorage.setItem('cc_pending_return_path', '/circles/c-1');
    arriveWithCode();
    mockedPost.mockResolvedValueOnce(sessionEnvelope as never);

    renderCallback();

    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/circles/c-1', { replace: true })
    );
  });

  it('leaves the pending invite code parked when the exchange fails (retry via /login)', async () => {
    setPendingInviteCode('ABC234');
    arriveWithCode();
    mockedPost.mockRejectedValueOnce({ success: false, error: { code: 'INVALID_TOKEN' } });

    renderCallback();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
    // Still parked — the "Back to Sign In" retry can complete the handoff.
    expect(sessionStorage.getItem('cc_pending_invite_code')).toBe('ABC234');
  });

  it('shows the error state (with a retry link to /login) when the provider returns an error', async () => {
    window.history.replaceState(null, '', '/auth/callback#error_description=server_error');

    renderCallback();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    const loginLink = screen.getByRole('link', { name: 'Back to sign in' });
    expect(loginLink).toHaveAttribute('href', '/login');
    expect(mockedPost).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('shows the gentle cancelled state (not an error) when the user denies OAuth consent', async () => {
    window.history.replaceState(
      null,
      '',
      '/auth/callback#error=access_denied&error_description=The+user+denied+the+request'
    );

    renderCallback();

    expect(
      await screen.findByText("No problem — you can sign in whenever you're ready.")
    ).toBeInTheDocument();
    // Deliberate cancel is not announced as an error
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // ...but it is still announced politely, same as any other status update.
    expect(screen.getByRole('status')).toHaveTextContent(
      "No problem — you can sign in whenever you're ready."
    );
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/login');
    expect(mockedPost).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('shows the error state when a started handshake returns no tokens', async () => {
    // A provider was parked, so this tab really did leave for the provider —
    // coming back empty-handed is a broken handshake, not a stale visit.
    setPendingAuthMethod('google');

    renderCallback();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('shows the error state when the oauth-session exchange fails, leaving storage empty', async () => {
    arriveWithCode();
    mockedPost.mockRejectedValueOnce({
      success: false,
      error: { code: 'INVALID_TOKEN' },
    });

    renderCallback();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(tokenAccessor.getAuthToken()).toBeNull();
    // NEGATIVE (1.4.6): a failed sign-in does NOT set the signed-in-before flag.
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  // ── Failure funnel ────────────────────────────────────────────────────────
  // Every terminal OAuth outcome used to report NOTHING here: login_started
  // fired at the button, the browser left for the provider, and a broken
  // return leg produced no event at all — so web OAuth failures were invisible
  // in the funnel. The codes are stable and mirror mobile's OAuthErrorCode
  // members; provider prose (`error_description`) must never be one of them.

  it('reports OAUTH_PROVIDER_ERROR with the parked provider, never the provider prose', async () => {
    const loginFailed = vi.spyOn(Analytics, 'loginFailed');
    setPendingAuthMethod('google');
    // The verifier parked at the start of this handshake must not survive to
    // pair with a later code.
    sessionStorage.setItem(PKCE_VERIFIER_KEY, 'parked-verifier');
    window.history.replaceState(
      null,
      '',
      '/auth/callback?error=server_error&error_description=Account+pat@example.com+is+blocked'
    );

    renderCallback();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(loginFailed).toHaveBeenCalledWith('google', 'OAUTH_PROVIDER_ERROR');
    // The free-text description never reaches analytics in any form.
    const [, reason] = loginFailed.mock.calls[0];
    expect(reason).not.toContain('pat@example.com');
    expect(reason).not.toContain('blocked');
    // Read-and-clear: the parked provider (and verifier) cannot be attributed
    // to a later sign-in.
    expect(sessionStorage.length).toBe(0);
    expect(mockedExchange).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
  });

  it('reports OAUTH_NO_TOKENS with the parked provider when a started handshake returns no tokens', async () => {
    const loginFailed = vi.spyOn(Analytics, 'loginFailed');
    setPendingAuthMethod('apple');

    renderCallback();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(loginFailed).toHaveBeenCalledWith('apple', 'OAUTH_NO_TOKENS');
    expect(sessionStorage.length).toBe(0);
  });

  it('reports OAUTH_NO_VERIFIER and never redeems a code this tab did not start', async () => {
    // A provider was parked (a handshake really started) but the verifier is
    // gone (cleared storage / code opened in another tab): the code cannot be
    // redeemed here, so no request is spent on it.
    const loginFailed = vi.spyOn(Analytics, 'loginFailed');
    setPendingAuthMethod('google');
    window.history.replaceState(null, '', '/auth/callback?code=orphan-code');

    renderCallback();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(loginFailed).toHaveBeenCalledWith('google', 'OAUTH_NO_VERIFIER');
    expect(mockedExchange).not.toHaveBeenCalled();
    expect(mockedPost).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
  });

  it('reports OAUTH_CODE_EXCHANGE_FAILED (never GoTrue prose) when the code is rejected; no backend call, verifier cleared', async () => {
    const loginFailed = vi.spyOn(Analytics, 'loginFailed');
    const loginCompleted = vi.spyOn(Analytics, 'loginCompleted');
    setPendingAuthMethod('apple');
    setPendingTermsConsent();
    sessionStorage.setItem(PKCE_VERIFIER_KEY, 'parked-verifier');
    window.history.replaceState(null, '', '/auth/callback?code=spent-code');
    mockedExchange.mockResolvedValueOnce({
      data: { session: null, user: null },
      error: { name: 'AuthApiError', message: 'invalid flow state, pat@example.com', status: 400 },
    } as never);

    renderCallback();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(mockedExchange).toHaveBeenCalledWith('spent-code');
    expect(loginFailed).toHaveBeenCalledWith('apple', 'OAUTH_CODE_EXCHANGE_FAILED');
    expect(loginCompleted).not.toHaveBeenCalled();
    expect(mockedPost).not.toHaveBeenCalled();
    expect(tokenAccessor.getAuthToken()).toBeNull();
    // Verifier, provider and parked terms all cleared — nothing survives.
    expect(sessionStorage.length).toBe(0);
    // NEGATIVE (1.4.6): a failed sign-in does NOT set the signed-in-before flag.
    expect(localStorage.length).toBe(0);
  });

  it('a thrown exchange (network) reports network_error, a stable failure', async () => {
    const loginFailed = vi.spyOn(Analytics, 'loginFailed');
    sessionStorage.setItem(PKCE_VERIFIER_KEY, 'parked-verifier');
    window.history.replaceState(null, '', '/auth/callback?code=c');
    mockedExchange.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    renderCallback();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(loginFailed).toHaveBeenCalledWith('oauth', 'network_error');
    expect(mockedPost).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(PKCE_VERIFIER_KEY)).toBeNull();
  });

  it('NEGATIVE R1: a refused exchange (provider answered, not a network drop) keeps OAUTH_CODE_EXCHANGE_FAILED', async () => {
    const loginFailed = vi.spyOn(Analytics, 'loginFailed');
    sessionStorage.setItem(PKCE_VERIFIER_KEY, 'parked-verifier');
    window.history.replaceState(null, '', '/auth/callback?code=c');
    mockedExchange.mockRejectedValueOnce(new Error('invalid grant'));
    renderCallback();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(loginFailed).toHaveBeenCalledWith('oauth', 'OAUTH_CODE_EXCHANGE_FAILED');
  });

  it('never forwards implicit-flow fragment tokens to the backend (the implicit path is gone)', async () => {
    // A legacy `#access_token=…` return for a handshake this tab started must
    // fail closed, not be exchanged.
    const loginFailed = vi.spyOn(Analytics, 'loginFailed');
    setPendingAuthMethod('google');
    window.history.replaceState(
      null,
      '',
      '/auth/callback#access_token=oauth-access&refresh_token=oauth-refresh&token_type=bearer'
    );

    renderCallback();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(loginFailed).toHaveBeenCalledWith('google', 'OAUTH_NO_TOKENS');
    expect(mockedExchange).not.toHaveBeenCalled();
    expect(mockedPost).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('');
  });

  it('reports NO failure event when the user cancels, but still clears the parked provider', async () => {
    const loginFailed = vi.spyOn(Analytics, 'loginFailed');
    setPendingAuthMethod('apple');
    window.history.replaceState(null, '', '/auth/callback#error=access_denied');

    renderCallback();

    expect(
      await screen.findByText("No problem — you can sign in whenever you're ready.")
    ).toBeInTheDocument();
    // A deliberate cancel is not a failure — mirrors mobile, which skips
    // analytics on CANCELLED.
    expect(loginFailed).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  it("reports the backend's own error code when the token exchange is rejected", async () => {
    const loginFailed = vi.spyOn(Analytics, 'loginFailed');
    setPendingAuthMethod('apple');
    arriveWithCode();
    mockedPost.mockRejectedValueOnce({ success: false, error: { code: 'INVALID_TOKEN' } });

    renderCallback();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(loginFailed).toHaveBeenCalledWith('apple', 'INVALID_TOKEN');
  });

  it('reports network_error when the token exchange never reached the backend', async () => {
    const loginFailed = vi.spyOn(Analytics, 'loginFailed');
    arriveWithCode();
    // A raw network rejection: no envelope, so no `err.error.code` to report.
    mockedPost.mockRejectedValueOnce({ code: 'ERR_NETWORK', isAxiosError: true });

    renderCallback();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(loginFailed).toHaveBeenCalledWith('oauth', 'network_error');
  });
});

// ── Parked TERMS acceptance on every failure path ──────────────────────────
// SignUpPage parks '1' before its provider redirect. Every callback that does
// NOT complete must drop it: left behind, the next successful callback in the
// same tab (a returning user's OAuth LOGIN, which parks nothing) consumed it
// and relayed `termsAccepted: true` for an account that ticked nothing.

describe('AuthCallbackPage — parked terms acceptance never survives a failed callback', () => {
  const TERMS_KEY = 'cc_pending_terms_consent';

  beforeEach(() => {
    mockNavigate.mockReset();
    mockedPost.mockReset();
    mockedExchange.mockReset();
    tokenAccessor.clear();
    localStorage.clear();
    sessionStorage.clear();
    useAuthStore.setState({ user: null, isAuthenticated: false, isBootstrapping: false });
    window.history.replaceState(null, '', '/auth/callback');
    setPendingTermsConsent();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('provider error: clears the parked terms', async () => {
    window.history.replaceState(null, '', '/auth/callback#error=server_error&error_description=boom');
    renderCallback();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(sessionStorage.getItem(TERMS_KEY)).toBeNull();
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('provider access_denied (cancel): clears the parked terms', async () => {
    window.history.replaceState(null, '', '/auth/callback?error=access_denied');
    renderCallback();
    expect(
      await screen.findByText("No problem — you can sign in whenever you're ready.")
    ).toBeInTheDocument();
    expect(sessionStorage.getItem(TERMS_KEY)).toBeNull();
  });

  it('missing tokens: clears the parked terms', async () => {
    setPendingAuthMethod('google');
    window.history.replaceState(null, '', '/auth/callback#token_type=bearer');
    renderCallback();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(sessionStorage.getItem(TERMS_KEY)).toBeNull();
  });

  it('stale visit (nothing started, nothing returned): clears the parked terms', async () => {
    window.history.replaceState(null, '', '/auth/callback#token_type=bearer');
    renderCallback();
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/login', { replace: true }));
    expect(sessionStorage.getItem(TERMS_KEY)).toBeNull();
  });

  it('oauth-session rejection: clears the parked terms', async () => {
    arriveWithCode('c', { access_token: 'a', refresh_token: 'r' });
    mockedPost.mockRejectedValueOnce({ success: false, error: { code: 'INVALID_TOKEN' } });
    renderCallback();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(sessionStorage.getItem(TERMS_KEY)).toBeNull();
  });

  it('exchange that never reached the backend (catch): clears the parked terms', async () => {
    arriveWithCode('c', { access_token: 'a', refresh_token: 'r' });
    mockedPost.mockRejectedValueOnce(new Error('Network Error'));
    renderCallback();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(sessionStorage.getItem(TERMS_KEY)).toBeNull();
  });

  it('a failed provider callback followed by an OAuth login relays NO termsAccepted', async () => {
    window.history.replaceState(null, '', '/auth/callback#error=server_error');
    const first = renderCallback();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    first.unmount();

    // Second handshake: a LOGIN, nothing parked by the login page.
    arriveWithCode('login-code', { access_token: 'login-access', refresh_token: 'login-refresh' });
    mockedPost.mockResolvedValueOnce(sessionEnvelope as never);
    renderCallback();

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/circles', { replace: true }));
    // signIn's own side effects may POST elsewhere; only the exchange matters.
    const exchanges = mockedPost.mock.calls.filter(([url]) => url === '/auth/oauth-session');
    expect(exchanges).toEqual([
      [
        '/auth/oauth-session',
        {
          access_token: 'login-access',
          refresh_token: 'login-refresh',
          signup_source: 'web',
          signup_source_detail: {},
        },
      ],
    ]);
  });
});

// ── Stale visit ────────────────────────────────────────────────────────────
// The scrub used to leave a bare /auth/callback in the address bar, which
// Chrome for Android then offered in history / omnibox / tiles. Re-opening it
// (no tokens, no error, no handshake started in this tab) fired
// login_failed OAUTH_NO_TOKENS and showed "Sign-in didn't complete" to a user
// who was, in fact, still signed in. Every prod OAUTH_NO_TOKENS was this.

describe('AuthCallbackPage — stale visit (bare /auth/callback re-opened)', () => {
  beforeEach(() => {
    mockNavigate.mockReset();
    mockedPost.mockReset();
    mockedExchange.mockReset();
    tokenAccessor.clear();
    localStorage.clear();
    sessionStorage.clear();
    useAuthStore.setState({ user: null, isAuthenticated: false, isBootstrapping: false });
    window.history.replaceState(null, '', '/auth/callback');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('signed in: lands on /circles with no failure event and no error screen', async () => {
    const loginFailed = vi.spyOn(Analytics, 'loginFailed');
    useAuthStore.setState({
      user: { id: 'user-1', email: 'pat@example.com', first_name: 'Pat', last_name: 'Rivera' },
      isAuthenticated: true,
      isBootstrapping: false,
    });

    renderCallback();

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/circles', { replace: true }));
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(loginFailed).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/');
  });

  it('signed out: goes to /login with no failure event and no error screen', async () => {
    const loginFailed = vi.spyOn(Analytics, 'loginFailed');

    renderCallback();

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/login', { replace: true }));
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(loginFailed).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('holds the spinner until the session check resolves, then redirects', async () => {
    const loginFailed = vi.spyOn(Analytics, 'loginFailed');
    useAuthStore.setState({ isBootstrapping: true });

    renderCallback();

    expect(screen.getByText('Signing you in...')).toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();

    act(() => {
      useAuthStore.setState({
        user: { id: 'user-1', email: 'pat@example.com', first_name: 'Pat', last_name: 'Rivera' },
        isAuthenticated: true,
        isBootstrapping: false,
      });
    });

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/circles', { replace: true }));
    expect(loginFailed).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a PKCE-shaped ?code= leftover with nothing started is stale too', async () => {
    const loginFailed = vi.spyOn(Analytics, 'loginFailed');
    window.history.replaceState(null, '', '/auth/callback?code=abc123');

    renderCallback();

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/login', { replace: true }));
    expect(loginFailed).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
  });

  it('still read-and-clears the parked terms and analytics answers', async () => {
    setPendingTermsConsent();
    setPendingAnalyticsConsent(false);

    renderCallback();

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/login', { replace: true }));
    expect(sessionStorage.getItem('cc_pending_terms_consent')).toBeNull();
    expect(sessionStorage.getItem('cc_pending_analytics_consent')).toBeNull();
    expect(localStorage.getItem('cc_pending_analytics_consent')).toBeNull();
  });
});

// FIRST RUN FUNNEL (owner 2026-11-22): the Apple / Google ACCOUNT step finishes here (mobile parity:
// completed only when the account was created), and a sign-up handshake that fails or is cancelled
// is a failed account step.
describe('AuthCallbackPage — first run funnel (account)', () => {
  let stepCompleted: ReturnType<typeof vi.spyOn>;
  let stepFailed: ReturnType<typeof vi.spyOn>;
  beforeEach(async () => {
    const { resetFirstRunFunnelForTests, setFirstRunPath } = await import('@/lib/firstRunFunnel');
    mockNavigate.mockReset();
    mockedPost.mockReset();
    mockedExchange.mockReset();
    tokenAccessor.clear();
    localStorage.clear();
    sessionStorage.clear();
    resetFirstRunFunnelForTests();
    setFirstRunPath('google');
    useAuthStore.setState({ user: null, isAuthenticated: false, isBootstrapping: false });
    window.history.replaceState(null, '', '/auth/callback');
    stepCompleted = vi.spyOn(Analytics, 'firstRunStepCompleted').mockImplementation(() => {});
    stepFailed = vi.spyOn(Analytics, 'firstRunStepFailed').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('POSITIVE: a sign-in that CREATED the account completes account once, path google', async () => {
    setPendingAuthMethod('google');
    arriveWithCode();
    mockedPost.mockResolvedValueOnce({ ...sessionEnvelope, data: { ...sessionEnvelope.data, is_new_user: true } } as never);
    renderCallback();
    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    expect(stepCompleted).toHaveBeenCalledTimes(1);
    expect(stepCompleted).toHaveBeenCalledWith('account', expect.any(String), 'google', undefined);
    expect(stepFailed).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a returning user (login) never completes the account step', async () => {
    setPendingAuthMethod('google');
    arriveWithCode();
    mockedPost.mockResolvedValueOnce(sessionEnvelope as never);
    renderCallback();
    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    expect(stepCompleted).not.toHaveBeenCalled();
  });

  it('POSITIVE: a SIGN-UP cancelled at the provider is a failed account with cancelled', async () => {
    setPendingAuthMethod('google');
    setPendingAnalyticsConsent(true);
    window.history.replaceState(null, '', '/auth/callback#error=access_denied');
    renderCallback();
    await screen.findByText("No problem — you can sign in whenever you're ready.");
    expect(stepFailed).toHaveBeenCalledTimes(1);
    expect(stepFailed).toHaveBeenCalledWith('account', 'cancelled', 'google');
  });

  it('NEGATIVE: a LOGIN cancelled at the provider (no sign-up parked) is not a first-run failure', async () => {
    setPendingAuthMethod('google');
    window.history.replaceState(null, '', '/auth/callback#error=access_denied');
    renderCallback();
    await screen.findByText("No problem — you can sign in whenever you're ready.");
    expect(stepFailed).not.toHaveBeenCalled();
  });

  it('POSITIVE: a sign-up whose session exchange the server refuses is a failed account (server)', async () => {
    setPendingAuthMethod('apple');
    setPendingAnalyticsConsent(false);
    arriveWithCode();
    mockedPost.mockRejectedValueOnce({ success: false, error: { code: 'SERVER_ERROR', message: 'x' } });
    renderCallback();
    await waitFor(() => expect(stepFailed).toHaveBeenCalledWith('account', 'server', 'google'));
    expect(stepCompleted).not.toHaveBeenCalled();
  });
});
