import { useCallback, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { authApi } from '@/api/auth';
import { Button } from '@/components/ui';
import { SignupConsentBoxes, consentError } from '@/components/auth/SignupConsentBoxes';
import { isEuropeanBrowser } from '@/lib/marketingRegion';
import { clearNewAccountAsk, type NewAccountAsk } from '@/lib/newAccountAsk';

/**
 * The signed-in first run's consent gate (1.4.6, owner + Fable P2/P3): an account CREATED from the login page with
 * Apple or Google never saw the sign-up page's REQUIRED boxes, so "Who are you caring for?" asks them here, unticked,
 * before anything is stored or created: the 18+/Terms box and, in Europe, the health-data box. Ticked, the answer
 * is recorded (POST /auth/accept-terms, `healthDataConsent: true` only when given) before the first answer moves on.
 * No usage-data and no marketing box (owner removed them from onboarding). Mobile twin: same rule, same test ids
 * (`first-run-consents`, `fr-terms-box`, `fr-health-box`).
 */
export function useSignedInConsentGate(ask: NewAccountAsk | null): {
  boxes: ReactElement | null;
  gate: () => Promise<boolean>;
} {
  const { t } = useTranslation('auth');
  const [europe] = useState(() => isEuropeanBrowser());
  const [terms, setTerms] = useState(false);
  const [health, setHealth] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const recordedRef = useRef<string | null>(null);

  const gate = useCallback(async (): Promise<boolean> => {
    if (!ask || recordedRef.current === ask.userId) return true;
    const missing = consentError(t as (key: string) => string, { termsAccepted: terms, europe, healthAccepted: health });
    if (missing) {
      setMessage(missing);
      return false;
    }
    // Every write retries (owner rule): three tries, then say so and keep the page.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await authApi.acceptTerms(europe && health ? { healthDataConsent: true } : undefined);
        recordedRef.current = ask.userId;
        clearNewAccountAsk();
        setMessage(null);
        return true;
      } catch {
        if (attempt < 2) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }
    setMessage(t('common:errors.saveFailed'));
    return false;
  }, [ask, terms, health, europe, t]);

  const boxes = ask ? (
    <div data-testid="first-run-consents">
      <SignupConsentBoxes
        termsAccepted={terms}
        onTermsChange={(next) => {
          setTerms(next);
          if (next) setMessage(null);
        }}
        europe={europe}
        healthAccepted={health}
        onHealthChange={setHealth}
        error={message}
      />
    </div>
  ) : null;

  return { boxes, gate };
}

export interface SignedInFirstRunExtrasProps {
  /** The consent boxes from `useSignedInConsentGate` (null unless the account was created from the login page). */
  consentBoxes: ReactElement | null;
  onInviteCode: () => void;
  /** The invitations banner, gated behind the boxes (only while they are pending). */
  invitations?: ReactElement | null;
}

/**
 * What the signed-in first run adds under "Who are you caring for?" (1.4.6): the required boxes for an account made
 * from the login page, and the invite-code door. Sign out is in the account menu; invitations show in the banner.
 */
export function SignedInFirstRunExtras({
  consentBoxes,
  onInviteCode,
  invitations,
}: SignedInFirstRunExtrasProps): ReactElement {
  const { t } = useTranslation('members');
  return (
    <div className="mt-5 flex flex-col gap-4">
      {invitations}
      {consentBoxes}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        fullWidth
        onClick={onInviteCode}
        offlineKind="change"
        data-testid="first-run-invite-code"
      >
        {t('picker.empty.inviteCode')}
      </Button>
    </div>
  );
}
