import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { authApi, getApiError } from '@/api/auth';
import { supabase } from '@/lib/supabase';
import { PKCE_VERIFIER_KEY, clearPkceVerifier, pkceVerifierStorage } from '@/lib/pkceVerifierStorage';
import { useAuthStore } from '@/store/authStore';
import { useAuth } from '@/hooks/useAuth';
import { peekPendingInviteCode } from '@/lib/pendingInviteCode';
import { consumePendingReturnPath } from '@/lib/returnPath';
import { consumePendingAuthMethod } from '@/lib/pendingAuthMethod';
import { clearPendingTermsConsent, consumePendingTermsConsentSource } from '@/lib/pendingTermsConsent';
import { clearPendingHealthConsent, consumePendingHealthConsent } from '@/lib/pendingHealthConsent';
import { consumePendingAnalyticsConsent } from '@/lib/pendingAnalyticsConsent';
import { consumeEmailPreferencesIntent, queueEmailPreferencesForSignup } from '@/lib/emailPreferencesSync';
import { recordAnalyticsConsentDecision } from '@/lib/analyticsConsentDecision';
import { queueAnalyticsConsentForSignup } from '@/lib/analyticsConsentSync';
import { Analytics } from '@/lib/analytics';
import { authFailureCode } from '@/lib/apiErrors';
import { firstRunFailReason, firstRunFunnel, setFirstRunPath } from '@/lib/firstRunFunnel';
import { isEuropeanBrowser } from '@/lib/marketingRegion';
import { setNewAccountAsk } from '@/lib/newAccountAsk';
import { Button, Spinner } from '@/components/ui';
import { AuthShell } from '@/components/auth/AuthShell';
import { AuthTopBar } from '@/components/auth/AuthTopBar';
import { TerminalState } from '@/components/auth/TerminalState';

// Task 8b — OAuth redirect callback (PKCE since 2026-10-01).
// The provider (via Supabase) returns a one-time authorization CODE in the
// query string — never tokens. The URL is scrubbed from the address bar IMMEDIATELY
// (before any network call); the code is traded for a session with the PKCE
// verifier parked in this tab's sessionStorage (`exchangeCodeForSession`, a
// POST — tokens only ever travel in request/response bodies), the session is
// handed to the backend for an httpOnly cookie session, and then discarded.
// Tokens are never logged and never written to any storage (see
// lib/pkceVerifierStorage.ts). The old implicit flow put the tokens themselves
// in the fragment, and Chrome's global history kept them even after the scrub.

export default function AuthCallbackPage(): ReactElement {
  const { t } = useTranslation('auth');
  const navigate = useNavigate();
  const signIn = useAuthStore((state) => state.signIn);
  const { isAuthenticated, isBootstrapping } = useAuth();
  const [failure, setFailure] = useState<'error' | 'cancelled' | null>(null);
  // A visit that carried nothing from a provider — see the stale branch below.
  const [stale, setStale] = useState(false);
  const ranRef = useRef(false);

  useEffect(() => {
    // StrictMode runs effects twice — the URL is scrubbed on the first pass,
    // so the exchange must only ever run once.
    if (ranRef.current) return;
    ranRef.current = true;

    // Capture the raw fragment + query SYNCHRONOUSLY, then scrub the code
    // (and any provider error prose) from the URL IMMEDIATELY — before any parsing, await, analytics call, or
    // identify — so they never sit in history, referrers, session replay, or
    // logs. Everything below reads ONLY from these captured strings; nothing
    // may touch window.location.hash/search again.
    //
    // Scrubbed to '/', NOT back to '/auth/callback': the bare callback URL
    // ended up in Chrome's history/omnibox/tiles, and re-opening it later (no
    // tokens, still signed in) read as a broken handshake. '/' is safe to
    // revisit — AuthGuard routes it to /circles or /login. The router still
    // believes it is on /auth/callback until the navigate below replaces this
    // entry; router-owned `history.state` is kept so its index stays intact.
    const rawHash = window.location.hash;
    const rawSearch = window.location.search;
    window.history.replaceState(window.history.state, '', '/');

    const hashParams = new URLSearchParams(rawHash.startsWith('#') ? rawHash.slice(1) : rawHash);
    const queryParams = new URLSearchParams(rawSearch);

    const oauthError =
      hashParams.get('error_description') ||
      queryParams.get('error_description') ||
      hashParams.get('error') ||
      queryParams.get('error');
    const code = queryParams.get('code');
    // The verifier this tab parked when the handshake started. Absent means
    // the code cannot be redeemed here (a re-opened history entry, another
    // tab/browser, cleared storage) — don't spend a request on it.
    const hasVerifier = pkceVerifierStorage.getItem(PKCE_VERIFIER_KEY) !== null;

    if (oauthError || !code || !hasVerifier) {
      // Nothing to redeem: drop the verifier so it cannot pair with a later code.
      clearPkceVerifier();
      // access_denied means the user deliberately cancelled the provider's
      // consent screen — that deserves a shrug, not a failure message.
      const cancelled =
        hashParams.get('error') === 'access_denied' ||
        queryParams.get('error') === 'access_denied' ||
        oauthError === 'access_denied';
      // Consumed on EVERY exit path, not just the happy one: the module's
      // contract is read-and-clear so a stale provider can never be attributed
      // to a later, unrelated sign-in.
      const pendingMethod = consumePendingAuthMethod();
      const method = pendingMethod ?? 'oauth';
      // Same read-and-clear contract for the parked ANALYTICS answer, and for
      // the same reason: no account was created here, so nothing is recorded —
      // but the parked value must not survive to be attributed to a later,
      // unrelated sign-in (this browser can be signed in as a different
      // account minutes from now). A retry re-renders the signup page with the
      // box unticked and parks a fresh answer.
      // A parked answer means the handshake started on /signup: a failed first-run ACCOUNT step.
      const fromSignup = consumePendingAnalyticsConsent() !== null;
      // …and for the parked TERMS acceptance. Left behind, the next successful
      // callback in this tab (e.g. a returning user's OAuth LOGIN from /login,
      // which parks no terms of its own) consumed it and relayed
      // `termsAccepted: true` for an account that ticked nothing. The exchange
      // path below consumes it before its try, so its failures clear it too.
      clearPendingTermsConsent();
      clearPendingHealthConsent();
      // STALE VISIT: nothing redeemable from a provider (no error, and no code
      // or no verifier to pair it with) AND no handshake was started in this
      // tab. That is a re-opened bookmark / history entry / omnibox suggestion,
      // not a failed sign-in — every prod OAUTH_NO_TOKENS was this ($direct,
      // no login_started). Under PKCE a re-opened history entry still carries
      // its spent `?code=`, which is why a code without a verifier counts. No
      // failure event, no error screen: the spinner stays up until App's
      // bootstrap resolves, then the effect below sends the visitor where they
      // belong.
      if (!oauthError && pendingMethod === null) {
        setStale(true);
        return;
      }
      // First run funnel: the Apple / Google account step did not finish (cancelled at the provider
      // is its own reason, so a shrug is not counted as a bug).
      if (fromSignup) firstRunFunnel.failed('account', cancelled ? 'cancelled' : 'unknown');
      if (!cancelled) {
        // Until now this branch reported NOTHING, so a broken web OAuth login
        // was invisible in the funnel: login_started fired at the button, the
        // browser left for the provider, and no terminal event ever landed.
        //
        // A STABLE CODE, never `oauthError`: that string is provider prose
        // (`error_description` is free text and can name the account), which is
        // both a user-text leak and an unbounded analytics dimension. The two
        // codes mirror mobile's OAuthErrorCode members so a `login_failed`
        // breakdown reads across platforms.
        //
        // OAUTH_NO_TOKENS keeps its pre-PKCE name ("the redirect brought back
        // nothing redeemable" — now: no code) so the funnel reads across the
        // switch. OAUTH_NO_VERIFIER: a code arrived for a handshake this tab
        // did not start (or whose storage was cleared).
        Analytics.loginFailed(
          method,
          oauthError ? 'OAUTH_PROVIDER_ERROR' : !code ? 'OAUTH_NO_TOKENS' : 'OAUTH_NO_VERIFIER'
        );
      }
      setFailure(cancelled ? 'cancelled' : 'error');
      return;
    }

    void (async () => {
      // The page that started the handshake parked the acceptance (SignUpPage's
      // checkbox, or the "By continuing with Google or Apple" line on LoginPage) — relay it so
      // the backend records users.terms_accepted_at. The backend only ever
      // fills a NULL, never overwrites an existing consent timestamp.
      const termsSource = consumePendingTermsConsentSource();
      // Only the sign-up box is a tick. The Login line is relayed below, after the exchange, for a returning
      // account only (a new one is asked on its first run).
      const termsAccepted = termsSource === 'signup';
      // 1.4.6: parked only when the European box was shown AND ticked; otherwise the key is never sent.
      const healthDataConsent = consumePendingHealthConsent();
      // Consumed HERE, before the exchange, so it is cleared on every outcome
      // — a failed exchange must not leave an answer parked for a later,
      // unrelated sign-in. Held in a local and only RECORDED below, on
      // success: no account, no decision. `null` means nothing was parked (an
      // OAuth LOGIN, not a signup).
      const analyticsAnswer = consumePendingAnalyticsConsent();
      // The sign-up marketing-consent answer: consumed here on every outcome, queued below ONLY for an account
      // this sign-in created (a returning user who tapped "Sign up with Google" must never have it applied).
      const emailPrefsAnswer = consumeEmailPreferencesIntent();
      // Trade the one-time code (+ this tab's verifier) for the provider
      // session. auth-js removes the verifier itself on every outcome; the
      // explicit clear is belt-and-braces so it can never pair with a later
      // code. The session is held ONLY in these locals.
      let accessToken: string;
      let refreshToken: string;
      try {
        const { data, error } = await supabase.auth.exchangeCodeForSession(code);
        if (error || !data.session) throw error ?? new Error('no session');
        accessToken = data.session.access_token;
        refreshToken = data.session.refresh_token;
      } catch (exchangeErr) {
        // Never the error message: GoTrue prose. A stable code only.
        Analytics.loginFailed(
          consumePendingAuthMethod() ?? 'oauth',
          authFailureCode(exchangeErr, undefined, 'OAUTH_CODE_EXCHANGE_FAILED')
        );
        if (analyticsAnswer !== null) firstRunFunnel.failed('account', firstRunFailReason(exchangeErr));
        setFailure('error');
        return;
      } finally {
        clearPkceVerifier();
      }
      try {
        // Backend validates the access token, moves the refresh token into the
        // httpOnly cookie, and returns a cookie-mode session (no refresh_token).
        const response = await authApi.oauthSession({
          access_token: accessToken,
          refresh_token: refreshToken,
          ...(termsAccepted ? { termsAccepted: true as const } : {}),
          ...(healthDataConsent ? { healthDataConsent: true as const } : {}),
        });
        // RECORD THE PARKED ANALYTICS ANSWER BEFORE `signIn`. The store's
        // `signIn` calls `identifyUser`, and `identifyUser` refuses unless the
        // mode is 'full' — so recording after it would leave a brand-new
        // CONSENTING user unidentified for the rest of the session, silently,
        // with the Profile toggle reading ON. `null` means nothing was parked
        // (an OAuth LOGIN, not a signup): record nothing and leave whatever
        // decision this browser already holds alone.
        //
        // …AND ONLY FOR AN ACCOUNT THIS SIGN-IN CREATED. The Sign-up page's
        // provider buttons work for EXISTING accounts too, and its analytics
        // box defaults to unticked, so a returning user who taps "Sign up with
        // Google" arrives here with a parked DECLINE they never chose. Recorded,
        // its server half withdraws their consent and deletes their PostHog
        // person and events — including a mobile user grandfathered ON. The
        // backend decides new-vs-returning from GoTrue's own timestamps; only
        // an explicit `true` counts. A missing field (a backend older than the
        // flag) is treated as RETURNING: losing a new user's answer is
        // recoverable from Profile, deleting a returning user's history is not.
        // The parked value was already consumed above, so it is cleared either
        // way and cannot leak into a later sign-in.
        if (analyticsAnswer !== null && response.data.is_new_user === true) {
          recordAnalyticsConsentDecision(analyticsAnswer, {
            id: response.data.user.id,
          });
          // The SERVER half of the same answer, and it has to be written HERE,
          // before `signIn`: `signIn` runs `flushAnalyticsConsentSync`, which
          // is what DELIVERS this marker. Recorded after it (or written
          // asynchronously and not awaited) the decision races its own flush
          // and is dropped for exactly the signups that go through a provider —
          // mobile shipped that bug and found it by mutation.
          //
          // Queued rather than POSTed from here: `signIn` has not run yet, so
          // this page's own request would carry whatever token the browser
          // already holds — and /auth/callback is public, so on a shared
          // browser that is somebody else's account. Delivery happens one line
          // below under the arriving user's own token.
          queueAnalyticsConsentForSignup(analyticsAnswer, response.data.user.id);
        }
        if (emailPrefsAnswer && response.data.is_new_user === true) {
          queueEmailPreferencesForSignup(response.data.user.id, emailPrefsAnswer);
        }
        const parkedMethod = consumePendingAuthMethod();
        // CREATED FROM THE LOGIN PAGE (1.4.6): a new account with no parked analytics answer was never shown
        // the sign-up page's boxes. Record what an unticked box records there (analytics declined, marketing
        // region without consent) and have the first run ask. Before `signIn`, which delivers both.
        if (analyticsAnswer === null && response.data.is_new_user === true) {
          const id = response.data.user.id;
          recordAnalyticsConsentDecision(false, { id });
          queueAnalyticsConsentForSignup(false, id);
          if (parkedMethod === 'apple' || parkedMethod === 'google') {
            queueEmailPreferencesForSignup(id, {
              region: isEuropeanBrowser() ? 'europe' : 'other',
              consent: false,
              path: parkedMethod,
            });
            setNewAccountAsk({ userId: id, provider: parkedMethod });
            setFirstRunPath(parkedMethod);
          }
        }
        signIn(response.data.session, response.data.user);
        if (termsSource === 'login' && response.data.is_new_user !== true) {
          // Returning account through the Login line: unchanged, the backend fills a NULL only. Best effort with
          // retries (every write retries); a failure leaves the column as it was.
          void (async () => {
            for (let attempt = 0; attempt < 3; attempt += 1) {
              try {
                await authApi.acceptTerms();
                return;
              } catch {
                if (attempt < 2) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
              }
            }
          })();
        }
        // Fire the OAuth completion event exactly once, only on success. The
        // provider was parked in sessionStorage before the redirect (consumed
        // above); fall back to the generic 'oauth' method when
        // it's absent rather than guessing a provider.
        //
        // A sign-in that CREATED the account is a signup: the backend decides
        // new-vs-returning from GoTrue's own timestamps and only an explicit
        // `true` counts (a backend older than the flag reads as returning).
        // Exactly one of the two events fires.
        const method = parkedMethod ?? 'oauth';
        if (response.data.is_new_user === true) {
          Analytics.signupCompleted(method, { healthConsent: healthDataConsent });
          // First run funnel: the Apple / Google ACCOUNT step finished (the server created the
          // account). The path (`apple` / `google`, or `invited`) survived the redirect in this tab.
          firstRunFunnel.completed('account');
        } else Analytics.loginCompleted(method);
        // An invite handoff parks its code in sessionStorage (router state
        // cannot survive the OAuth full-page redirect) — detour through the
        // invite page. PEEK, don't consume: InviteLandingPage's own effect
        // does the consume-and-auto-accept, so clearing it here would strand
        // the visitor on a card they have to tap "Accept" on manually.
        //
        // The path the user was sent to /login from (an email deep link, with
        // its query string) wins, exactly as it does for email/password login;
        // it is consumed (cleared) either way so it can never apply twice.
        const returnPath = consumePendingReturnPath();
        const pendingInvite = returnPath ? null : peekPendingInviteCode();
        navigate(returnPath ?? (pendingInvite ? `/invite/${pendingInvite}` : '/circles'), {
          replace: true,
        });
      } catch (err) {
        // The token exchange itself failed (backend rejected the tokens, or the
        // request never landed). Report the backend's own error CODE when there
        // is one — `getApiError` reads `err.error.code` and returns nothing for
        // a raw network rejection, which falls back to the mobile-matching
        // SESSION_FAILED shape. Never the message: it is server prose.
        Analytics.loginFailed(
          consumePendingAuthMethod() ?? 'oauth',
          authFailureCode(err, getApiError(err)?.code, 'OAUTH_SESSION_FAILED')
        );
        if (analyticsAnswer !== null) firstRunFunnel.failed('account', firstRunFailReason(err));
        setFailure('error');
      }
    })();
  }, [navigate, signIn]);

  // Stale-visit resolution. Reads the same bootstrap state AuthGuard does (the
  // silent cookie refresh is kicked off once in App.tsx) rather than probing
  // the session itself; the destinations match the success path and AuthGuard.
  useEffect(() => {
    if (!stale || isBootstrapping) return;
    navigate(isAuthenticated ? '/circles' : '/login', { replace: true });
  }, [stale, isBootstrapping, isAuthenticated, navigate]);

  if (failure === 'cancelled') {
    return (
      <AuthShell>
        <AuthTopBar />
        <TerminalState
          icon="alert-circle-outline"
          title={t('callback.errorTitle')}
          body={<span role="status">{t('callback.cancelled')}</span>}
        >
          <Button as={Link} to="/login" variant="primary" size="lg" fullWidth>
            {t('callback.backToLogin')}
          </Button>
        </TerminalState>
      </AuthShell>
    );
  }

  if (failure === 'error') {
    return (
      <AuthShell>
        <AuthTopBar />
        <TerminalState
          icon="alert-circle-outline"
          title={t('callback.errorTitle')}
          body={<span role="alert">{t('callback.error')}</span>}
        >
          <Button as={Link} to="/login" variant="primary" size="lg" fullWidth>
            {t('callback.backToLogin')}
          </Button>
        </TerminalState>
      </AuthShell>
    );
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-bg p-6">
      <Spinner size={32} />
      <p role="status" aria-live="polite" className="m-0 text-sm text-ink-3">
        {t('callback.signingIn')}
      </p>
    </main>
  );
}
