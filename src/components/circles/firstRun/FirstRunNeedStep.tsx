import { useEffect, useRef, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Analytics } from '@/lib/analytics';
import { updateFirstRunDraft, type FirstRunNeed } from '@/lib/firstRunDraft';
import { firstRunFunnel } from '@/lib/firstRunFunnel';
import { FirstRunRows } from './FirstRunRows';

import { WarmHeading } from './WarmHeading';
/**
 * 1.4.6 page 4 (mock 03): "What do you need to keep track of first?" Medications / Appointments / Tasks as tap rows
 * with their section colours. The answer opens that one form (page 5); there is no type switch after it.
 */
export function FirstRunNeedStep({ onDone }: { onDone: (need: FirstRunNeed) => void }): ReactElement {
  const { t } = useTranslation('circles');
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    firstRunFunnel.viewed('need');
    headingRef.current?.focus();
  }, []);
  const pick = (id: string): void => {
    const need = id as FirstRunNeed;
    updateFirstRunDraft({ need });
    Analytics.firstRunNeedSelected(need);
    firstRunFunnel.completed('need');
    onDone(need);
  };
  return (
    <div className="flex flex-col gap-5" data-testid="first-run-need">
      <WarmHeading ref={headingRef} id="first-run-need-heading" subtitle={t('firstRun.v146.sub.need')}>
        {t('firstRun.v146.need.title')}
      </WarmHeading>
      <FirstRunRows
        labelledBy="first-run-need-heading"
        onPick={pick}
        options={[
          {
            id: 'medication',
            label: t('firstRun.v146.need.medications'),
            icon: 'medical-outline',
            tone: 'clay',
            testId: 'fr-need-medication',
          },
          {
            id: 'appointment',
            label: t('firstRun.v146.need.appointments'),
            icon: 'calendar-outline',
            tone: 'dusk',
            testId: 'fr-need-appointment',
          },
          {
            id: 'task',
            label: t('firstRun.v146.need.tasks'),
            icon: 'checkbox-outline',
            tone: 'moss',
            testId: 'fr-need-task',
          },
        ]}
      />
    </div>
  );
}
