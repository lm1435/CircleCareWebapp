import { useEffect, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card, Text } from '@/components/ui';
import { Analytics } from '@/lib/analytics';
import { answerTipsOffer, tipsForcedOff, useTipsStore } from './tipsStore';

/** Is the question due? `tips_mode` is `ask`, tips are supported and the person has not answered yet. */
export function useTipsOfferDue(): boolean {
  return useTipsStore((s) => s.supported && s.mode === 'ask' && !s.answered) && !tipsForcedOff();
}

/**
 * "Want tips as you go?" with "Show me" / "No thanks": the quiet way to offer tips instead of starting one unasked.
 * Inline (never an overlay or dialog; nothing is blocked), styled like the Today Tips row, ~64px. It is shown on
 * the required first-run item form and, for anyone who has not answered, in place of the switch on Today.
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
  const due = useTipsOfferDue();
  const mode = useTipsStore((s) => s.mode);
  useEffect(() => {
    if (due) Analytics.tipsOfferShown({ surface, tipsMode: mode });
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
      <div role="group" aria-labelledby={`tips-offer-${surface}`} className="flex items-center gap-1">
        <Button
          size="sm"
          variant="primary"
          data-testid="tips-offer-show"
          onClick={() => answerTipsOffer('show', surface)}
        >
          {t('tips.offer.show')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          tone="neutral"
          data-testid="tips-offer-no"
          onClick={() => answerTipsOffer('no_thanks', surface)}
        >
          {t('tips.offer.no')}
        </Button>
      </div>
    </Card>
  );
}
