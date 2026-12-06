import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { authApi, getApiError } from '@/api/auth';
import { useAuthStore } from '@/store/authStore';
import { peekPendingInviteCode } from '@/lib/pendingInviteCode';
import { setPendingAuthMethod } from '@/lib/pendingAuthMethod';
import { clearPendingTermsConsent, setPendingTermsConsent } from '@/lib/pendingTermsConsent';
import { clearPendingAnalyticsConsent } from '@/lib/pendingAnalyticsConsent';
import { clearPendingHealthConsent } from '@/lib/pendingHealthConsent';
import { setPendingReturnPath, toReturnPath } from '@/lib/returnPath';
import { markEmailLinkNeededLogin } from '@/lib/emailLinkLanding';
import { supabase } from '@/lib/supabase';
import { hasSignedInBefore } from '@/lib/signedInBefore';
import { Analytics } from '@/lib/analytics';
import { authFailureCode, isAuthRateLimitedError, isRateLimitError } from '@/lib/apiErrors';
import { useGuardedSubmit } from '@/hooks/useGuardedSubmit';
import { Button, Card, Text, TextField } from '@/components/ui';
import { AuthShell } from '@/components/auth/AuthShell';
import { AuthTopBar } from '@/components/auth/AuthTopBar';
import { AppFirstBlock } from '@/components/appFirst/AppFirstBlock';
import { AuthHeader } from '@/components/auth/AuthHeader';
import { AuthDivider } from '@/components/auth/AuthDivider';
import { clearEmailPreferencesIntent } from '@/lib/emailPreferencesSync';
import { OAuthButtons } from '@/components/auth/OAuthButtons';

// Task 8 — email/password login (cookie mode) + Google/Apple OAuth broker.
// The apiClient request interceptor adds `X-Session-Mode: cookie` +
// withCredentials to /auth/* calls, so the refresh token lands in the
// httpOnly cookie and never appears in the response body.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type OAuthProvider = 'google' | 'apple';

interface FieldErrors {
  email?: string;
  password?: string;
}

export default function LoginPage(): ReactElement {
  const { t } = useTranslation(['auth', 'circles']);
  const navigate = useNavigate();
  const location = useLocation();
  const signIn = useAuthStore((state) => state.signIn);
  // No sensible fallback route for Login — when there's no prior history
  // (AuthGuard redirected here with `replace`, making /login history entry 0),
  // hide the back control instead of rendering a dead/site-exiting button.

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  // AuthGuard preserved the intended location — return there after sign-in.
  // The WHOLE location is kept (pathname + search + hash): an email deep link's
  // `?date=&eventId=&src=` must survive the login, not just its pathname. Only a
  // same-origin relative path is accepted (lib/returnPath.ts).
  const from = (
    location.state as { from?: { pathname?: string; search?: string; hash?: string } } | null
  )?.from;
  const stateDestination = from && from.pathname !== '/login' ? toReturnPath(from) : null;

  // An email link that needed a login first: remember it so the landing event
  // reports app_state 'signed_out' (the marker is matched to this exact path).
  // The sign-in page never asks for marketing consent: an answer left parked by an abandoned sign-up attempt
  // must not be relayed by an OAuth sign-in from here.
  useEffect(() => {
    clearEmailPreferencesIntent();
    // 1.4.6: Sign in is the landing for someone signed in on this browser before.
    if (hasSignedInBefore()) Analytics.firstRunLandingViewed('returning');
  }, []);
  useEffect(() => {
    if (stateDestination) markEmailLinkNeededLogin(stateDestination);
  }, [stateDestination]);

  // VerifyEmailPage lands here when the OTP verified but the auto sign-in
  // session couldn't be established — acknowledge the verification instead of
  // showing a silent login form.
  const emailVerified = Boolean(
    (location.state as { emailVerified?: boolean } | null)?.emailVerified
  );

  // Focus the inline error when it appears (auth failures are inline, not toasts).
  useEffect(() => {
    if (formError) errorRef.current?.focus();
  }, [formError]);

  // `isSubmitting` below is the LOADING state, not the guard — see
  // `useGuardedSubmit` for why a state flag cannot stop a second submit
  // dispatched before React commits the first one's render (three
  // `login_started` events in 52 ms on 2026-09-03, three of five limiter
  // attempts burned, RATE_LIMIT 1.5 s later). The wrapper below is the guard.
  const submitLogin = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setFormError(null);

    const trimmedEmail = email.trim();
    const errors: FieldErrors = {};
    if (!trimmedEmail) {
      errors.email = t('validation.emailRequired');
    } else if (!EMAIL_RE.test(trimmedEmail)) {
      errors.email = t('validation.emailInvalid');
    }
    if (!password) {
      errors.password = t('validation.passwordRequired');
    }
    setFieldErrors(errors);
    if (errors.email) {
      emailRef.current?.focus();
      return;
    }
    if (errors.password) {
      passwordRef.current?.focus();
      return;
    }

    setIsSubmitting(true);
    Analytics.loginStarted('email');
    try {
      const response = await authApi.login({ email: trimmedEmail, password });
      signIn(response.data.session, response.data.user);
      Analytics.loginCompleted('email');
      // Router state wins when present (the invite landing page clears its
      // pending code once authenticated). With no state — e.g. an invitee who
      // bounced through /signup and came back — fall back to any invite code
      // parked in sessionStorage. Peek, don't consume: the invite landing
      // page's auto-accept effect needs to find the code still parked.
      const pendingInvite = stateDestination ? null : peekPendingInviteCode();
      navigate(
        stateDestination ?? (pendingInvite ? `/invite/${pendingInvite}` : '/circles'),
        { replace: true }
      );
    } catch (err) {
      const apiError = getApiError(err);
      // PHI-safe: only the backend error CODE, never the email or full error.
      // A throttled attempt is the limiter working, not a failure: own event (the digest counts login_failed).
      if (isAuthRateLimitedError(err) || isRateLimitError(err)) Analytics.loginRateLimited('email');
      else Analytics.loginFailed('email', authFailureCode(err, apiError?.code, 'LOGIN_FAILED'));
      if (apiError?.code === 'EMAIL_NOT_VERIFIED') {
        const verifyEmail = apiError.email || trimmedEmail;
        // Best-effort fresh code before the verify screen (mirrors mobile).
        authApi.resendOtp({ email: verifyEmail }).catch(() => undefined);
        // Email travels in router state, NEVER in query params.
        navigate('/verify-email', { state: { email: verifyEmail, notVerified: true } });
        return;
      }
      // A 429 must say WAIT, not "try again": every retry during the limiter
      // window is another hit on the same bucket and extends the lockout.
      setFormError(
        isAuthRateLimitedError(err)
          ? t('authRateLimited')
          : isRateLimitError(err)
          ? t('rateLimited')
          : apiError?.code === 'LOGIN_FAILED'
            ? t('login.errors.invalidCredentials')
            : t('login.errors.loginFailed')
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmit = useGuardedSubmit(submitLogin);

  // Guarded for the same reason, and more urgently: nothing here sets
  // `isSubmitting`, so the OAuth buttons were never even visually disabled
  // while a handshake was starting — two clicks fired two `login_started`
  // events and two `signInWithOAuth` redirects. One guard covers both
  // providers: only one handshake can be in flight at a time.
  const startOAuth = async (provider: OAuthProvider): Promise<void> => {
    setFormError(null);
    Analytics.loginStarted(provider);
    // Park the provider so /auth/callback can fire an accurate completion event
    // with the right method after the full-page OAuth redirect (router state
    // and this closure are both gone by then).
    setPendingAuthMethod(provider);
    // Same for the return path: router state (`from`) is gone after the redirect.
    setPendingReturnPath(stateDestination);
    // These buttons also CREATE accounts. The line under them is not a tick (Fable, 1.4.6): it is parked as
    // 'login', so /auth/callback relays it for a RETURNING account only (the backend fills a NULL, as before);
    // a NEW account is asked the required boxes on its first run and records them once ticked.
    // No analytics answer is given here: one left by an abandoned sign-up attempt is dropped.
    setPendingTermsConsent('login');
    clearPendingAnalyticsConsent();
    // Sign in asks no health question: a box ticked on an abandoned sign-up must not be relayed from here.
    clearPendingHealthConsent();
    const failureMessage =
      provider === 'google' ? t('login.errors.googleFailed') : t('login.errors.appleFailed');
    try {
      // Supabase is an OAuth handshake broker ONLY — the browser redirects to
      // the provider and returns to /auth/callback?code=… (PKCE: the verifier
      // is parked in this tab's sessionStorage here), where the code is traded
      // for a session that is handed to our backend for an httpOnly cookie.
      const { error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
          skipBrowserRedirect: false,
        },
      });
      if (error) {
        // The handshake never started: nothing parked may reach a later sign-in.
        clearPendingTermsConsent();
        Analytics.loginFailed(provider, 'OAUTH_INIT_FAILED');
        setFormError(failureMessage);
      }
    } catch {
      clearPendingTermsConsent();
      Analytics.loginFailed(provider, 'OAUTH_INIT_FAILED');
      setFormError(failureMessage);
    }
  };

  const handleOAuth = useGuardedSubmit(startOAuth);

  return (
    <AuthShell>
      {/* Login is the root of the signed-out flow: no back control. */}
      <AuthTopBar />
      <AuthHeader title={t('login.title')} subtitle={t('login.subtitle')} />

      {/* APP FIRST: on a phone or tablet, the one reason to get the app, above the form (never blocks it). */}
      <div className="mb-4 empty:hidden">
        <AppFirstBlock surface="login" inviteCode={peekPendingInviteCode() ?? undefined} />
      </div>

      {emailVerified && !formError ? (
        <div role="status" className="mb-4">
          <Card variant="filled" padding="sm">
            <Text variant="caption" className="text-ink-2">
              {t('verifyOtp.verifiedSignInNotice')}
            </Text>
          </Card>
        </div>
      ) : null}
      {formError ? (
        <div ref={errorRef} role="alert" tabIndex={-1} className="mb-4">
          <Card variant="filled" padding="sm">
            <Text variant="caption" className="text-terracotta-deep!">
              {formError}
            </Text>
          </Card>
        </div>
      ) : null}

      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
        <TextField
          ref={emailRef}
          id="login-email"
          name="email"
          type="email"
          label={t('login.emailLabel')}
          placeholder={t('login.emailPlaceholder')}
          // "username", not "email" (decided 2026-09-29, same on mobile's
          // textContentType): password managers key the saved credential on the
          // field marked username; type=email keeps the keyboard and validation.
          autoComplete="username"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={fieldErrors.email}
        />

        <div className="flex flex-col gap-1.5">
          <TextField
            ref={passwordRef}
            id="login-password"
            name="password"
            type="password"
            showToggle
            toggleLabels={{ show: t('login.showPassword'), hide: t('login.hidePassword') }}
            label={t('login.passwordLabel')}
            placeholder={t('login.passwordPlaceholder')}
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            error={fieldErrors.password}
          />
          <div className="flex items-center justify-end">
            <Link
              to="/forgot-password"
              className="inline-flex min-h-[44px] items-center text-sm font-semibold text-moss"
            >
              {t('login.forgotPassword')}
            </Link>
          </div>
        </div>

        <Button type="submit" variant="primary" size="lg" fullWidth loading={isSubmitting}>
          {isSubmitting ? t('login.signingIn') : t('login.signInButton')}
        </Button>
      </form>

      <AuthDivider label={t('login.orContinueWith')} />

      <OAuthButtons
        disabled={isSubmitting}
        appleLabel={t('login.continueWithApple')}
        googleLabel={t('login.continueWithGoogle')}
        onApple={() => void handleOAuth('apple')}
        onGoogle={() => void handleOAuth('google')}
      />

      {/* 1.4.6 (mock 02, right): the sign-up row becomes the two doors a returning person needs: a new circle
          (the first run) and an invite code. */}
      <div className="mt-6 flex flex-col items-center border-t border-line pt-4">
        <Link
          to="/signup"
          data-testid="login-start-new-circle"
          className="inline-flex min-h-[44px] items-center text-md font-semibold text-moss"
        >
          {t('circles:firstRun.v146.login.startNew')}
        </Link>
        <Link
          to="/signup"
          state={{ stage: 'code' }}
          data-testid="login-invite-code"
          className="inline-flex min-h-[44px] items-center text-md font-semibold text-moss"
        >
          {t('signup.inviteCode.haveCode')}
        </Link>
      </div>

      {/* The pre-auth walkthrough, for a visitor who has no account yet. */}
      <p className="m-0 text-center">
        <Link
          to="/how-it-works"
          state={{ previewSource: 'login' }}
          className="inline-flex min-h-[44px] items-center text-sm font-semibold text-moss"
        >
          {t('preview.seeHowItWorks')}
        </Link>
      </p>

      {/* Quiet way back to an unentered email code. Carries the typed address
          in router state (never the query string) when it looks valid. */}
      <p className="m-0 text-center">
        <Link
          to="/verify-email/start"
          state={EMAIL_RE.test(email.trim()) ? { email: email.trim() } : undefined}
          className="inline-flex min-h-[44px] items-center text-sm text-ink-3 underline"
        >
          {t('verifyRequest.link')}
        </Link>
      </p>

      <Link
        to="/help"
        state={{ helpSource: 'login' }}
        className="mt-6 inline-flex min-h-[44px] w-full items-center justify-center text-sm text-ink-3 underline"
      >
        {t('needHelp')}
      </Link>
    </AuthShell>
  );
}
