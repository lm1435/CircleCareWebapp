import { useEffect, useRef, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/ui';
import { Analytics, type MarketingConsentPath } from '@/lib/analytics';

export interface MarketingConsentBoxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The sign-up path this visit is on (`invited` for a code holder, else `email`). */
  path: MarketingConsentPath;
}

/**
 * Optional marketing-email consent, shown on the sign-up screen to people in Europe only (the page decides;
 * outside Europe this is never rendered). A real labelled checkbox, never pre-ticked, never blocks anything.
 * Same control mechanics as the analytics box next to it: a visually hidden native input inside a label that
 * wraps icon + sentence, so the whole row is a 44px target and Space toggles it.
 */
export function MarketingConsentBox({ checked, onChange, path }: MarketingConsentBoxProps): ReactElement {
  const { t } = useTranslation('auth');
  const shown = useRef(false);
  useEffect(() => {
    // Once per page visit, when the box renders.
    if (shown.current) return;
    shown.current = true;
    Analytics.marketingConsentShown(path);
  }, [path]);
  return (
    <div className="flex items-start gap-3" data-testid="marketing-consent">
      <label htmlFor="marketingConsent" className="flex min-h-[44px] cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          id="marketingConsent"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          className="peer sr-only"
        />
        <Icon
          name={checked ? 'checkbox' : 'square-outline'}
          size="chrome"
          className={`mt-0.5 shrink-0 rounded-sm peer-focus-visible:ring-2 peer-focus-visible:ring-moss peer-focus-visible:ring-offset-2 ${
            checked ? 'text-moss-deep' : 'text-ink-3'
          }`}
        />
        <span className="text-sm leading-snug text-ink-2">{t('signup.marketing.label')}</span>
      </label>
    </div>
  );
}
