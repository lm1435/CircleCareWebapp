import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { Link, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { authApi, getApiError } from '@/api/auth';
import { supabase } from '@/lib/supabase';
import { setPendingAuthMethod } from '@/lib/pendingAuthMethod';
import { setPendingReturnPath } from '@/lib/returnPath';
import { peekPendingSignupEmail, setPendingSignupEmail } from '@/lib/pendingSignupEmail';
import { setPendingTermsConsent, clearPendingTermsConsent } from '@/lib/pendingTermsConsent';
import { clearPendingHealthConsent, setPendingHealthConsent } from '@/lib/pendingHealthConsent';
import {
  setPendingAnalyticsConsent,
  clearPendingAnalyticsConsent,
} from '@/lib/pendingAnalyticsConsent';
import { recordAnalyticsConsentDecision } from '@/lib/analyticsConsentDecision';
import { setAnalyticsConsentOwner } from '@/lib/analyticsConsent';
import { queueAnalyticsConsentForSignup } from '@/lib/analyticsConsentSync';
import { Analytics, type MarketingConsentPath } from '@/lib/analytics';
import { isEuropeanBrowser } from '@/lib/marketingRegion';
import {
  clearEmailPreferencesIntent,
  queueEmailPreferencesForSignup,
  setEmailPreferencesIntent,
  type EmailPreferencesAnswer,
} from '@/lib/emailPreferencesSync';
import {
  authFailureCode,
  isAuthRateLimitedError,
  isEmailQuotaExceededError,
  isEmailRateLimitError,
  isRateLimitError,
} from '@/lib/apiErrors';
import { useGuardedSubmit } from '@/hooks/useGuardedSubmit';
import { utf8ByteLength } from '@/lib/utf8ByteLength';
import {
  PASSWORD_LOWERCASE,
  PASSWORD_NUMBER,
  PASSWORD_SPECIAL,
  PASSWORD_UPPERCASE,
} from '@/lib/passwordPolicy';
import { Button, Card, TEXT_CLASS, Text, TextField } from '@/components/ui';
import { validateWithZod, focusFirstError, type FieldErrors } from '@/components/ui/useZodForm';
import { AuthShell } from '@/components/auth/AuthShell';
import { AuthTopBar } from '@/components/auth/AuthTopBar';
import { AppFirstBlock } from '@/components/appFirst/AppFirstBlock';
import { AuthHeader } from '@/components/auth/AuthHeader';
import { OAuthButtons } from '@/components/auth/OAuthButtons';
import { PasswordRequirements } from '@/components/auth/PasswordRequirements';
import { SignupConsentBoxes, consentError } from '@/components/auth/SignupConsentBoxes';
import { useAuthBack } from '@/components/auth/useAuthBack';
import { normalizeLocale } from '@/i18n/locales';
import { peekPendingInviteCode } from '@/lib/pendingInviteCode';
import { clearFirstRun, peekFirstRunDraft } from '@/lib/firstRunDraft';
import { firstRunFailReason, firstRunFunnel, setFirstRunPath } from '@/lib/firstRunFunnel';
import { FirstRunQuestions } from '@/components/circles/firstRun/FirstRunQuestions';
import { FirstRunTopBar } from '@/components/circles/firstRun/FirstRunTopBar';
import { WEB_FIRST_RUN_STEPS } from '@/components/circles/firstRun/FlowProgress';
import { CircleEmblem } from '@/components/circles/firstRun/CircleEmblem';
import { JoinCodeField } from '@/components/circles/JoinCodeField';
import { isCompleteJoinCode } from '@/lib/joinCode';
import { NAME_MAX } from '@/components/circles/firstRun/FirstRunNameStep';

/**
 * SIGN UP = the 1.4.6 first run before the account (contract "Page order"):
 *
 *   questions  who > their first name (not for self-care) > need > first item (FirstRunQuestions; draft only)
 *   account    "Save {{name}}'s circle": Apple, Google, "Use email instead", the required 18+/Terms box and, in
 *              Europe only, the required health-data box. Nothing else (no marketing / usage-data box).
 *   email      first name, email, password (no last name), "Create account" -> /verify-email
 *   code       "I have an invite code" (-> /invite/:code)
 *
 * An invited person (a parked invite code) starts on the account page: no questions, no progress bar; the same
 * required boxes. The backend creates the user and emails a 6-digit OTP but returns NO session, so the email path
 * goes to /verify-email; Apple / Google go through /auth/callback. After sign-in the circle picker forms the circle
 * and sends the drafted item (CirclePickerPage / FirstRunCircleMoment).
 */

type OAuthProvider = 'google' | 'apple';
type Stage = 'questions' | 'account' | 'email' | 'code';

const PASSWORD_MAX_LENGTH_ISSUE = 'password-max-length';

// Web mirror of mobile's signUpSchema (backend signUpSchema parity). No last name (1.4.6, owner 12-05: optional and
// not asked). GoTrue/bcrypt rejects passwords over 72 UTF-8 BYTES, so the `.refine` is the actual cap.
const signUpSchema = z.object({
  first_name: z.string().trim().min(1).max(NAME_MAX),
  email: z.string().trim().email(),
  password: z
    .string()
    .min(8)
    .max(72, PASSWORD_MAX_LENGTH_ISSUE)
    .regex(PASSWORD_UPPERCASE)
    .regex(PASSWORD_LOWERCASE)
    .regex(PASSWORD_NUMBER)
    .regex(PASSWORD_SPECIAL)
    .refine((value) => utf8ByteLength(value) <= 72, PASSWORD_MAX_LENGTH_ISSUE),
});

const FIELD_ORDER = ['first_name', 'email', 'password'];

interface SignUpLocationState {
  /** "I have an invite code" from the landing or Sign in. */
  stage?: 'code';
}

export default function SignUpPage(): ReactElement {
  const { t, i18n } = useTranslation(['auth', 'circles']);
  const navigate = useNavigate();
  const location = useLocation();
  const { goBack } = useAuthBack('/welcome');

  // BROWSER-BACK GATE: a signup that succeeded parked its address; coming back by history (POP) goes to the code
  // page instead of a blank form whose re-submit trips the 60 s send cooldown.
  const navigationType = useNavigationType();
  const [parkedEmail] = useState<string | null>(() =>
    navigationType === 'POP' ? peekPendingSignupEmail() : null
  );
  useEffect(() => {
    if (parkedEmail) navigate('/verify-email', { replace: true, state: { email: parkedEmail } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [firstName, setFirstName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const [invited] = useState(() => peekPendingInviteCode() !== null);
  // Funnel path before a way to sign up is chosen: `unknown` (1.4.6). Set on the FIRST render, before the first
  // page's own mount effect reports its view.
  useState(() => {
    if (!invited) setFirstRunPath('unknown');
    return null;
  });
  const [stage, setStage] = useState<Stage>(() => {
    if (invited) return 'account';
    if ((location.state as SignUpLocationState | null)?.stage === 'code') return 'code';
    const draft = peekFirstRunDraft();
    // Back from the code page, a cancelled provider: the answers are kept, so the account page shows again.
    return draft && (draft.item || draft.itemSkipped) ? 'account' : 'questions';
  });
  useEffect(() => {
    if (invited) {
      // An invited person never answers the care questions; any answers are dropped.
      clearFirstRun();
      setFirstRunPath('invited');
    }
  }, [invited]);
  useEffect(() => {
    if (stage === 'account') firstRunFunnel.viewed('account');
    if (stage === 'code') firstRunFunnel.viewed('join');
    if (stage === 'account' || stage === 'email' || stage === 'code') {
      document.getElementById(`signup-${stage}-heading`)?.focus();
    }
  }, [stage]);

  const draft = stage === 'account' && !invited ? peekFirstRunDraft() : null;
  const [inviteCodeInput, setInviteCodeInput] = useState('');

  // REQUIRED boxes, unticked. Europe: the second (health data) box, also on the invited sign-up.
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [europe] = useState(() => isEuropeanBrowser());
  const [healthAccepted, setHealthAccepted] = useState(false);
  const [consentMessage, setConsentMessage] = useState<string | null>(null);
  const healthGiven = europe && healthAccepted;
  const missingConsent = (): string | null =>
    consentError(t as (key: string) => string, { termsAccepted, europe, healthAccepted });
  // Re-check live once the error is up (it clears when the boxes are ticked).
  useEffect(() => {
    if (consentMessage) setConsentMessage(missingConsent());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [termsAccepted, healthAccepted]);
  /** Marketing is not asked at sign-up (decision 4): recorded as not agreed, region kept. */
  const marketingAnswer = (path: MarketingConsentPath): EmailPreferencesAnswer =>
    europe ? { region: 'europe', consent: false, path } : { region: 'other', consent: false, path };

  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (formError) errorRef.current?.focus();
  }, [formError]);

  const messageFor = (field: string, rawMessage?: string): string => {
    switch (field) {
      case 'first_name':
        return t('signup.errors.firstNameRequired');
      case 'email':
        return email.trim() ? t('validation.emailInvalid') : t('validation.emailRequired');
      case 'password':
        return rawMessage === PASSWORD_MAX_LENGTH_ISSUE
          ? t('validation.passwordMaxLength')
          : t('signup.errors.passwordRules');
      default:
        return t('signup.errors.signUpFailed');
    }
  };

  const submitSignUp = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setFormError(null);

    const result = validateWithZod(signUpSchema, {
      first_name: firstName.trim(),
      email: email.trim(),
      password,
    });
    if (!result.success) {
      const localized: FieldErrors = {};
      for (const key of Object.keys(result.errors)) localized[key] = messageFor(key, result.errors[key]);
      setFieldErrors(localized);
      focusFirstError(localized, FIELD_ORDER);
      firstRunFunnel.failed('account', 'validation');
      return;
    }
    // The boxes were ticked on the account page; this is the belt-and-braces guard (never create without them).
    const missing = missingConsent();
    if (missing) {
      setFormError(missing);
      firstRunFunnel.failed('account', 'validation');
      return;
    }

    setFieldErrors({});
    setIsSubmitting(true);
    Analytics.signupStarted('email');
    try {
      const response = await authApi.signup({
        email: result.data.email,
        password: result.data.password,
        first_name: result.data.first_name,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        language: normalizeLocale(i18n.resolvedLanguage || i18n.language),
        termsAccepted: true,
        ...(healthGiven ? { healthDataConsent: true as const } : {}),
      });
      // Usage data is not asked at sign-up (decision 4): recorded as not agreed, under the NEW account's id, only
      // once an account provably exists (a blocked domain gets a fake 200 with no data).
      const newUserId = response?.data?.user?.id;
      if (newUserId) {
        recordAnalyticsConsentDecision(false);
        setAnalyticsConsentOwner(newUserId);
        queueAnalyticsConsentForSignup(false, newUserId);
        queueEmailPreferencesForSignup(newUserId, marketingAnswer(invited ? 'invited' : 'email'));
      }
      Analytics.signupCompleted('email', { healthConsent: healthGiven });
      firstRunFunnel.completed('account');
      setPendingSignupEmail(result.data.email);
      navigate('/verify-email', { state: { email: result.data.email } });
    } catch (err) {
      const apiError = getApiError(err);
      const message = (apiError?.message ?? '').toLowerCase();
      const alreadyExists =
        apiError?.code === 'USER_EXISTS' || message.includes('already') || message.includes('registered');
      Analytics.signupFailed('email', authFailureCode(err, apiError?.code, 'SIGNUP_FAILED'));
      firstRunFunnel.failed('account', alreadyExists ? 'already_exists' : firstRunFailReason(err));
      if (isEmailRateLimitError(err)) {
        setPendingSignupEmail(result.data.email);
        navigate('/verify-email', { state: { email: result.data.email, notice: 'rateLimited' } });
        return;
      }
      setFormError(
        isEmailQuotaExceededError(err)
          ? t('signup.errors.emailQuotaExceeded')
          : isAuthRateLimitedError(err)
            ? t('authRateLimited')
            : isRateLimitError(err)
              ? t('rateLimited')
              : apiError?.code === 'SIGNUP_FAILED'
                ? t('signup.errors.signUpRejected')
                : alreadyExists
                  ? t('signup.errors.emailExists')
                  : t('signup.errors.signUpFailed')
      );
    } finally {
      setIsSubmitting(false);
    }
  };
  const handleSubmit = useGuardedSubmit(submitSignUp);

  const startOAuth = async (provider: OAuthProvider): Promise<void> => {
    setFormError(null);
    // Apple and Google do nothing but say what is missing until the required boxes are ticked.
    const missing = missingConsent();
    if (missing) {
      setConsentMessage(missing);
      return;
    }
    // Parked across the full-page redirect; /auth/callback relays them for a NEW account only.
    setPendingTermsConsent();
    if (healthGiven) setPendingHealthConsent();
    else clearPendingHealthConsent();
    setPendingAnalyticsConsent(false);
    setEmailPreferencesIntent(marketingAnswer(invited ? 'invited' : provider));
    Analytics.signupStarted(provider);
    if (!invited) setFirstRunPath(provider);
    setPendingAuthMethod(provider);
    setPendingReturnPath(null);
    const failureMessage =
      provider === 'google' ? t('login.errors.googleFailed') : t('login.errors.appleFailed');
    // The handshake never started: unpark everything, so a later sign-in in this tab cannot consume it.
    const unparkHandshake = (): void => {
      clearPendingAnalyticsConsent();
      clearPendingTermsConsent();
      clearPendingHealthConsent();
      clearEmailPreferencesIntent();
    };
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
          skipBrowserRedirect: false,
        },
      });
      if (error) {
        unparkHandshake();
        Analytics.signupFailed(provider, 'OAUTH_INIT_FAILED');
        firstRunFunnel.failed('account', firstRunFailReason(error));
        setFormError(failureMessage);
      }
    } catch (err) {
      unparkHandshake();
      Analytics.signupFailed(provider, 'OAUTH_INIT_FAILED');
      firstRunFunnel.failed('account', firstRunFailReason(err));
      setFormError(failureMessage);
    }
  };
  const handleOAuth = useGuardedSubmit(startOAuth);

  const useEmail = (): void => {
    const missing = missingConsent();
    if (missing) {
      setConsentMessage(missing);
      return;
    }
    setConsentMessage(null);
    if (!invited) setFirstRunPath('email');
    setStage('email');
  };

  if (parkedEmail) return <></>;

  const errorCard = formError ? (
    <div ref={errorRef} role="alert" tabIndex={-1} className="mb-4">
      <Card variant="filled" padding="sm">
        <Text variant="caption" className="text-terracotta-deep!">
          {formError}
        </Text>
      </Card>
    </div>
  ) : null;

  const signInRow = (
    <p className="m-0 mt-6 text-center text-sm text-ink-3">
      {t('signup.hasAccount')}{' '}
      <Link to="/login" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-moss">
        {t('signup.signIn')}
      </Link>
    </p>
  );

  // ── "I have an invite code" ────────────────────────────────────────────────────────────────────────
  if (stage === 'code') {
    const ready = isCompleteJoinCode(inviteCodeInput);
    return (
      <AuthShell align="top" heroValueProps={false}>
        <AuthTopBar
          onBack={() => {
            firstRunFunnel.back('join');
            setInviteCodeInput('');
            if ((location.state as SignUpLocationState | null)?.stage === 'code') goBack();
            else setStage('questions');
          }}
        />
        <AuthHeader
          title={t('signup.inviteCode.title')}
          subtitle={t('circles:joinModal.subtitle')}
          headingId="signup-code-heading"
        />
        <form
          noValidate
          className="flex flex-col gap-4"
          data-testid="signup-invite-code"
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready) return;
            navigate(`/invite/${encodeURIComponent(inviteCodeInput)}`);
          }}
        >
          <JoinCodeField
            id="signup-invite-code-input"
            label={t('circles:joinModal.codeLabel')}
            value={inviteCodeInput}
            onChange={setInviteCodeInput}
          />
          <Button type="submit" size="md" fullWidth disabled={!ready} data-testid="signup-invite-code-continue">
            {t('circles:firstRun.continue')}
          </Button>
        </form>
      </AuthShell>
    );
  }

  // ── Pages 2-5 ──────────────────────────────────────────────────────────────────────────────────────
  if (stage === 'questions') {
    return (
      <AuthShell align="top" heroValueProps={false}>
        <FirstRunQuestions
          entry="web"
          initialStage={peekFirstRunDraft()?.need ? 'item' : 'who'}
          onExit={goBack}
          onDone={() => setStage('account')}
        />
      </AuthShell>
    );
  }

  // ── 6a: the email form ─────────────────────────────────────────────────────────────────────────────
  if (stage === 'email') {
    const emailDraft = invited ? null : peekFirstRunDraft();
    const emailRecipient = emailDraft?.isSelfCare ? null : (emailDraft?.recipientName ?? null);
    return (
      <AuthShell align="top" heroValueProps={false}>
        {invited ? (
          <AuthTopBar onBack={() => setStage('account')} />
        ) : (
          <FirstRunTopBar onBack={() => setStage('account')} step={WEB_FIRST_RUN_STEPS} />
        )}
        <h1 id="signup-email-heading" tabIndex={-1} className={`${TEXT_CLASS.pageTitle} m-0 mb-5 outline-none`}>
          {/* Mock 05, 6a: the email form keeps the page-6 title ("Save Rosa's circle"); invited: "Create account". */}
          {invited
            ? t('signup.title')
            : emailRecipient
              ? t('circles:firstRun.v146.account.title', { name: emailRecipient })
              : t('circles:firstRun.v146.account.titleSelf')}
        </h1>
        {errorCard}
        <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4" data-testid="signup-email-form">
          <TextField
            id="first_name"
            name="first_name"
            type="text"
            label={t('signup.firstNameLabel')}
            placeholder={t('signup.firstNamePlaceholder')}
            autoComplete="given-name"
            required
            maxLength={NAME_MAX}
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
            error={fieldErrors.first_name}
          />
          <TextField
            id="email"
            name="email"
            type="email"
            label={t('signup.emailLabel')}
            placeholder={t('signup.emailPlaceholder')}
            // "username": password managers key the saved credential on it (decided 2026-09-29).
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={fieldErrors.email}
          />
          <TextField
            id="password"
            name="password"
            type="password"
            showToggle
            toggleLabels={{ show: t('login.showPassword'), hide: t('login.hidePassword') }}
            label={t('signup.passwordLabel')}
            placeholder={t('signup.passwordPlaceholder')}
            autoComplete="new-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={fieldErrors.password}
          />
          <PasswordRequirements value={password} />
          <Button type="submit" variant="primary" size="md" fullWidth loading={isSubmitting}>
            {isSubmitting ? t('signup.creatingAccount') : t('signup.createAccountButton')}
          </Button>
        </form>
        {invited ? signInRow : null}
      </AuthShell>
    );
  }

  // ── Page 6: save the circle (or, invited: create the account) ───────────────────────────────────────
  const recipient = draft?.isSelfCare ? null : (draft?.recipientName ?? null);
  const initial = (recipient?.trim()[0] ?? '').toLocaleUpperCase();
  return (
    <AuthShell align="top" heroValueProps={false}>
      {invited ? (
        <AuthTopBar
          onBack={() => {
            firstRunFunnel.back('account');
            goBack();
          }}
        />
      ) : (
        <FirstRunTopBar
          onBack={() => {
            firstRunFunnel.back('account');
            setStage('questions');
          }}
          step={WEB_FIRST_RUN_STEPS}
        />
      )}
      {invited ? (
        <AuthHeader title={t('signup.title')} subtitle={t('signup.subtitle')} headingId="signup-account-heading" />
      ) : (
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          {initial ? <CircleEmblem initial={initial} state="ready" size={120} seat={false} /> : null}
          <h1 id="signup-account-heading" tabIndex={-1} className={`${TEXT_CLASS.pageTitle} m-0 outline-none`}>
            {recipient
              ? t('circles:firstRun.v146.account.title', { name: recipient })
              : t('circles:firstRun.v146.account.titleSelf')}
          </h1>
          <Text variant="body" className="m-0 text-ink-2!">
            {t('circles:firstRun.v146.account.sub')}
          </Text>
        </div>
      )}

      {/* APP FIRST: on a phone or tablet, the one reason to get the app, above the methods (never blocks them). */}
      <div className="mb-4 empty:hidden">
        <AppFirstBlock surface="signup" inviteCode={peekPendingInviteCode() ?? undefined} />
      </div>
      {errorCard}

      <OAuthButtons
        disabled={isSubmitting}
        hideLegal
        appleLabel={t('login.continueWithApple')}
        googleLabel={t('login.continueWithGoogle')}
        appleTestId="fr-account-apple"
        googleTestId="fr-account-google"
        onApple={() => void handleOAuth('apple')}
        onGoogle={() => void handleOAuth('google')}
      />
      <div className="mt-2 flex justify-center">
        <Button type="button" variant="ghost" size="md" onClick={useEmail} data-testid="fr-account-email">
          {t('circles:firstRun.v146.account.useEmail')}
        </Button>
      </div>
      <div className="mt-4">
        <SignupConsentBoxes
          termsAccepted={termsAccepted}
          onTermsChange={setTermsAccepted}
          europe={europe}
          healthAccepted={healthAccepted}
          onHealthChange={setHealthAccepted}
          error={consentMessage}
        />
      </div>
      {invited ? (
        <>
          {signInRow}
          <Link
            to="/help"
            state={{ helpSource: 'signup' }}
            className="mt-6 inline-flex min-h-[44px] w-full items-center justify-center text-sm text-ink-3 underline"
          >
            {t('needHelp')}
          </Link>
        </>
      ) : null}
    </AuthShell>
  );
}
