import { useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Icon } from '@/components/ui';
import { legalUrl } from '@/lib/legalLinks';
import { Analytics } from '@/lib/analytics';

/**
 * The REQUIRED boxes on the 1.4.6 account page (contract decisions 1 and 2), both unticked:
 *  - 18+ and Terms / Privacy, for everyone (the shipped `signup.termsCheckbox` words);
 *  - health-data consent, ONLY when `europe` (EU + UK + CH + EEA, lib/marketingRegion).
 * Nothing else: no marketing or usage-data box (decision 4). A visually hidden native checkbox inside a label that
 * wraps icon + sentence: the whole row is the 44px target, Space toggles it, the links inside do not toggle it.
 * The page blocks Apple, Google and email until the required boxes are ticked; `error` names what is missing.
 */
export interface SignupConsentBoxesProps {
  termsAccepted: boolean;
  onTermsChange: (next: boolean) => void;
  europe: boolean;
  healthAccepted: boolean;
  onHealthChange: (next: boolean) => void;
  /** The inline error under the boxes (terms or health missing), or null. */
  error?: string | null;
}

function Box({
  id,
  checked,
  onChange,
  testId,
  invalid,
  describedBy,
  children,
}: {
  id: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  testId: string;
  invalid: boolean;
  describedBy?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="flex items-start gap-3" data-testid={testId}>
      <label htmlFor={id} className="flex min-h-[44px] cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          id={id}
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          aria-required="true"
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className="peer sr-only"
        />
        <Icon
          name={checked ? 'checkbox' : 'square-outline'}
          size="chrome"
          className={`mt-0.5 shrink-0 rounded-sm peer-focus-visible:ring-2 peer-focus-visible:ring-moss peer-focus-visible:ring-offset-2 ${
            checked ? 'text-moss-deep' : invalid ? 'text-terracotta-deep' : 'text-ink-3'
          }`}
        />
        <span className="text-sm leading-snug text-ink-2">{children}</span>
      </label>
    </div>
  );
}

export function SignupConsentBoxes({
  termsAccepted,
  onTermsChange,
  europe,
  healthAccepted,
  onHealthChange,
  error = null,
}: SignupConsentBoxesProps): ReactElement {
  const { t, i18n } = useTranslation('auth');
  const shownRef = useRef(false);
  useEffect(() => {
    if (!europe || shownRef.current) return;
    shownRef.current = true;
    Analytics.signupHealthConsentShown();
  }, [europe]);
  const link = (kind: 'terms' | 'privacy'): ReactElement => (
    <a
      className="font-semibold text-moss underline underline-offset-2"
      href={legalUrl(kind, i18n.language)}
      target="_blank"
      rel="noreferrer"
    />
  );
  const errorId = 'signup-consent-error';
  return (
    <div className="flex flex-col gap-2">
      <Box
        id="termsAccepted"
        testId="fr-terms-box"
        checked={termsAccepted}
        onChange={onTermsChange}
        invalid={!!error && !termsAccepted}
        describedBy={error ? errorId : undefined}
      >
        <Trans i18nKey="signup.termsCheckbox" ns="auth" components={{ terms: link('terms'), privacy: link('privacy') }} />
      </Box>
      {europe ? (
        <Box
          id="healthDataConsent"
          testId="fr-health-box"
          checked={healthAccepted}
          onChange={onHealthChange}
          invalid={!!error && !healthAccepted}
          describedBy={error ? errorId : undefined}
        >
          {t('signup.healthConsent')}
        </Box>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="m-0 text-sm font-medium text-terracotta-deep" data-testid="signup-consent-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The message for what is missing, or null when every required box is ticked. */
export function consentError(
  t: (key: string) => string,
  state: { termsAccepted: boolean; europe: boolean; healthAccepted: boolean }
): string | null {
  if (!state.termsAccepted) return t('signup.errors.termsRequired');
  if (state.europe && !state.healthAccepted) return t('signup.healthConsentRequired');
  return null;
}
