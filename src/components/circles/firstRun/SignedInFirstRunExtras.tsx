import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui';
import { AnalyticsConsentBox } from '@/components/auth/AnalyticsConsentBox';
import { MarketingConsentBox } from '@/components/auth/MarketingConsentBox';
import { getAnalyticsConsent } from '@/lib/analyticsConsent';
import { recordAnalyticsConsentDecision } from '@/lib/analyticsConsentDecision';
import { syncAnalyticsConsent } from '@/lib/analyticsConsentSync';
import { flushEmailPreferences, queueEmailPreferencesForSignup } from '@/lib/emailPreferencesSync';
import { isEuropeanBrowser } from '@/lib/marketingRegion';
import type { NewAccountAsk } from '@/lib/newAccountAsk';

export interface SignedInFirstRunExtrasProps {
  /** Set only for an account created from the login page. */
  ask: NewAccountAsk | null;
  onInviteCode: () => void;
}

/**
 * What the signed-in first run adds under "Who are you caring for?" (1.4.6): the invite-code door and, for an
 * account created from the login page, the sign-up page's two optional consent boxes. Existing parts only.
 * Sign out is in the account menu; pending invitations show in the banner above. Mobile twin:
 * components/firstRun/SignedInFirstRunExtras.tsx.
 */
export function SignedInFirstRunExtras({ ask, onInviteCode }: SignedInFirstRunExtrasProps): ReactElement {
  const { t } = useTranslation('members');
  const [analytics, setAnalytics] = useState(() => getAnalyticsConsent());
  const [marketing, setMarketing] = useState(false);

  return (
    <div className="mt-5 flex flex-col gap-4">
      {ask ? (
        <div className="flex flex-col gap-4" data-testid="first-run-consents">
          <AnalyticsConsentBox
            checked={analytics}
            onChange={(next) => {
              setAnalytics(next);
              recordAnalyticsConsentDecision(next, { id: ask.userId });
              void syncAnalyticsConsent(next, ask.userId);
            }}
          />
          {isEuropeanBrowser() ? (
            <MarketingConsentBox
              path={ask.provider}
              checked={marketing}
              onChange={(next) => {
                setMarketing(next);
                queueEmailPreferencesForSignup(ask.userId, {
                  region: 'europe',
                  consent: next,
                  path: ask.provider,
                });
                void flushEmailPreferences(ask.userId);
              }}
            />
          ) : null}
        </div>
      ) : null}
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
