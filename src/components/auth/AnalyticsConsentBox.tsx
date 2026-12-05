import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/ui';

export interface AnalyticsConsentBoxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/**
 * OPTIONAL analytics consent — the consent moment this app never had.
 * Same control mechanics as the Terms checkbox above (visually-hidden
 * native <input> inside a <label> wrapping icon + sentence, so the
 * whole row is a 44px target and Space toggles it), with three
 * deliberate differences:
 *
 * 1. It gates NOTHING. Submit and the OAuth buttons stay bound to
 * `termsAccepted` alone — analytics must never be a condition of
 * signing up.
 * 2. No `aria-required`, so assistive tech does not announce it as
 * something that must be answered to proceed.
 * 3. Declining is at least as easy as accepting: accepting costs one
 * click, declining costs none — and BOTH are written down when the
 * signup completes, which is what finally makes "declined"
 * distinguishable from "never asked".
 *
 * The full disclosure sits in an always-visible paragraph rather than
 * behind a "what's shared?" disclosure: material terms of a consent
 * should not be the part you have to go looking for. It is wired with
 * `aria-describedby` so a screen reader reads it with the control.
 *
 * Used by the sign-up page and, for an account created from the login page, by the first run (1.4.6).
 */
export function AnalyticsConsentBox({ checked, onChange }: AnalyticsConsentBoxProps): ReactElement {
  const { t } = useTranslation('auth');
  return (
    <div className="flex flex-col gap-2" data-testid="analytics-consent">
      <label htmlFor="analyticsAccepted" className="flex min-h-[44px] cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          id="analyticsAccepted"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          aria-describedby="analyticsConsentDetail"
          className="peer sr-only"
        />
        <Icon
          name={checked ? 'checkbox' : 'square-outline'}
          size="chrome"
          className={`mt-0.5 shrink-0 rounded-sm peer-focus-visible:ring-2 peer-focus-visible:ring-moss peer-focus-visible:ring-offset-2 ${
            checked ? 'text-moss-deep' : 'text-ink-3'
          }`}
        />
        <span className="text-sm leading-snug text-ink-2">{t('signup.analytics.label')}</span>
      </label>
      <p id="analyticsConsentDetail" className="m-0 pl-8 text-xs leading-relaxed text-ink-3">
        {t('signup.analytics.detail')}
      </p>
    </div>
  );
}
