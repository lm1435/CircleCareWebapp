import { useEffect, useRef, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Eyebrow, Icon, WarmCard } from '@/components/ui';
import { useHourCycle } from '@/hooks/useHourCycle';
import { Analytics } from '@/lib/analytics';
import { firstRunFunnel } from '@/lib/firstRunFunnel';
import { formatTimeOfDay } from '@/utils/timezone';
import { WarmHeading } from './WarmHeading';

export interface PayoffItem {
  type: 'medication' | 'appointment' | 'task';
  asNeeded: boolean;
}

/**
 * THE PAYOFF (1.4.6 build 6), web: what comes after the circle moment and before the onboarding paywall. A browser has
 * no push reminders, so it only ever says "saved" (mobile `FirstRunPayoffScreen` can also say "set" or ask), then
 * Continue. The card is a fixed made-up entry labelled "Example", never the person's own words. Shown once: the draft
 * is deleted before it appears, so a reload goes to Today. Invitees never reach the circle moment, so never this.
 */
export function FirstRunPayoff({
  item,
  recipientName,
  isSelfCare,
  circleId,
  onContinue,
}: {
  /** null = the first item was skipped. */
  item: PayoffItem | null;
  recipientName: string;
  isSelfCare: boolean;
  circleId: string;
  onContinue: () => void;
}): ReactElement {
  const { t, i18n } = useTranslation('circles');
  const hourCycle = useHourCycle();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const name = recipientName.trim();
  const self = isSelfCare || !name;

  const viewedRef = useRef(false);
  useEffect(() => {
    headingRef.current?.focus();
    if (viewedRef.current) return;
    viewedRef.current = true;
    Analytics.firstRunPayoffViewed({ itemType: item?.type ?? 'none', state: 'saved', asNeeded: item?.asNeeded === true });
    firstRunFunnel.viewed('all_set', circleId);
  }, [item, circleId]);

  // Literal keys (the static key audit cannot resolve a template string).
  let title: string;
  if (!item) title = self ? t('firstRun.ready.titleSelf') : t('firstRun.ready.title', { name });
  else if (item.type === 'medication')
    title = self ? t('firstRun.savedPayoff.medSavedSelf') : t('firstRun.savedPayoff.medSaved', { name });
  else if (item.type === 'appointment')
    title = self ? t('firstRun.allSet.titleApptSelf') : t('firstRun.allSet.titleAppt', { name });
  else title = self ? t('firstRun.allSet.titleTaskSelf') : t('firstRun.allSet.titleTask', { name });

  const body = !item
    ? t('firstRun.savedPayoff.bodyNone')
    : item.type !== 'medication'
      ? t('firstRun.savedPayoff.bodyDone')
      : item.asNeeded
        ? t('firstRun.savedPayoff.bodyAsNeeded')
        : t('firstRun.savedPayoff.bodyTaken');

  const kind = item?.type ?? 'medication';
  const exampleTitle =
    kind === 'appointment'
      ? t('firstRun.savedPayoff.exampleAppointment')
      : kind === 'task'
        ? t('firstRun.savedPayoff.exampleTask')
        : t('firstRun.savedPayoff.exampleMed');
  const times = {
    time: formatTimeOfDay(8, 0, hourCycle, i18n.language as never),
    doneTime: formatTimeOfDay(8, 2, hourCycle, i18n.language as never),
  };
  const exampleDetail =
    kind === 'medication'
      ? t('firstRun.savedPayoff.exampleTaken', times)
      : t('firstRun.savedPayoff.exampleDone', times);

  return (
    <div
      className="cc-warm-fade mx-auto flex min-h-[calc(100dvh-160px)] w-full max-w-md flex-col text-left"
      data-testid="first-run-payoff"
    >
      <Eyebrow className="mb-2 block font-semibold">{t('firstRun.savedPayoff.eyebrow')}</Eyebrow>
      <WarmHeading ref={headingRef} subtitle={body}>
        {title}
      </WarmHeading>
      <h2 className="m-0 mt-6 mb-2 text-sm font-semibold text-ink">{t('firstRun.savedPayoff.seeTitle')}</h2>
      <figure className="m-0" aria-label={t('firstRun.savedPayoff.example')} data-testid="first-run-payoff-example">
        <WarmCard className="flex items-center gap-3 p-4">
          <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-selected-fill text-on-selected">
            <Icon name="checkmark" size="row" />
          </span>
          <span className="min-w-0">
            <span className="block text-md font-semibold text-ink">{exampleTitle}</span>
            <span className="block text-sm text-ink">{exampleDetail}</span>
          </span>
        </WarmCard>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {[t('firstRun.savedPayoff.you'), 'M', 'J'].map((who) => (
            <span
              key={who}
              aria-hidden="true"
              className="inline-flex h-11 min-w-11 items-center justify-center rounded-full bg-selected-fill px-1 text-sm font-semibold text-on-selected"
            >
              {who}
            </span>
          ))}
          <figcaption className="ml-auto text-sm text-ink">{t('firstRun.savedPayoff.example')}</figcaption>
        </div>
      </figure>
      <div className="mt-auto pt-6">
        <Button size="lg" fullWidth onClick={onContinue} data-testid="first-run-payoff-continue">
          {t('firstRun.continue')}
        </Button>
      </div>
    </div>
  );
}
