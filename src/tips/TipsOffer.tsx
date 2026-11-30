import { useEffect, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card, Text } from '@/components/ui';
import { Analytics } from '@/lib/analytics';
import { TIP_CHROME_TEXT, useLargeText } from './textScale';
import { answerTipsOffer, reportOfferShown, tipsOfferVisible, useTipsStore } from './tipsStore';

/** Is the question due on this surface? See `tipsOfferVisible`. */
function useTipsOfferDue(surface: 'first_run' | 'today'): boolean {
  return useTipsStore((s) => tipsOfferVisible(s, surface));
}

/**
 * "Want tips as you go?" with "Show me" / "No thanks": the quiet way to offer tips instead of starting one unasked.
 * Inline (never an overlay or dialog; nothing is blocked), styled like the Today Tips row, ~64px. It is shown on
 * the required first-run item form and, for anyone who has not answered while the offer is open, in the Today slot.
 * "Show me" turns tips on (the screen's guide then starts by itself); "No thanks" turns them off for the account.
 */
export function TipsOffer({
  surface,
  className = '',
}: {
  surface: 'first_run' | 'today';
  className?: string;
}): ReactElement | null {
  const { t } = useTranslation('common');
  const due = useTipsOfferDue(surface);
  // Large text: the two answers stack full width (the same rule as the tip card); both share one size class.
  const stacked = useLargeText();
  useEffect(() => {
    if (due) {
      Analytics.tipsOfferShown({ surface });
      // The server stamps the offer's first-shown time once (new server only; idempotent).
      reportOfferShown();
    }
    // Once per time the question appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [due, surface]);
  if (!due) return null;
  return (
    <Card
      variant="filled"
      padding="none"
      data-testid={surface === 'today' ? 'tips-row' : 'tips-offer-first-run'}
      className={`flex min-h-[64px] flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-1.5 ${className}`}
    >
      <Text variant="label" as="p" id={`tips-offer-${surface}`} data-testid="tips-offer-title" className="m-0">
        {t('tips.offer.title')}
      </Text>
      <div
        role="group"
        aria-labelledby={`tips-offer-${surface}`}
        data-testid="tips-offer-actions"
        className={stacked ? 'flex w-full flex-col items-stretch gap-2' : 'flex items-center gap-1'}
      >
        <Button
          size="sm"
          variant="primary"
          data-testid="tips-offer-show"
          className={`${TIP_CHROME_TEXT} ${stacked ? 'w-full' : ''}`}
          onClick={() => answerTipsOffer('show', surface)}
        >
          {t('tips.offer.show')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          tone="neutral"
          data-testid="tips-offer-no"
          className={`${TIP_CHROME_TEXT} ${stacked ? 'w-full' : ''}`}
          onClick={() => answerTipsOffer('no_thanks', surface)}
        >
          {t('tips.offer.no')}
        </Button>
      </div>
    </Card>
  );
}
