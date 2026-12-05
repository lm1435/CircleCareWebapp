import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { SameDoseLinkedTime } from '@/utils/medicationGrouping';

/**
 * Every time a linked-medication question is about, as chips that never wrap inside ("12:00 PM" stays whole),
 * with the opened one marked "this one". The count in the sentence is the number of chips, so it agrees with
 * the title and the "All N times" button (1.4.6; mobile draws the same).
 */
export function LinkedTimes({
  name,
  own,
  others,
  clock,
  forAction = false,
}: {
  name: string;
  /** The opened time. */
  own: SameDoseLinkedTime;
  others: readonly SameDoseLinkedTime[];
  clock: (x: SameDoseLinkedTime) => string;
  /** Discontinue / Delete / Reactivate: only same-dose times are listed, so the lead never claims these are all. */
  forAction?: boolean;
}): ReactElement {
  const { t } = useTranslation('calendar');
  const times = [own, ...others].sort((a, b) => (a.time ?? '').localeCompare(b.time ?? ''));
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-base text-ink-2">
        {forAction
          ? t('linkedAction.timesLead', { name, total: times.length })
          : t('linkedEdit.takenAt', { name, total: times.length })}
      </p>
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0" data-testid="linked-times">
        {times.map((x) => {
          const mine = x.rootId === own.rootId;
          return (
            <li
              key={x.rootId}
              data-this-one={mine || undefined}
              className={`inline-flex min-h-8 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-sm font-semibold tabular-nums text-ink ${
                mine ? 'border-moss bg-moss-soft' : 'border-line bg-bg-2'
              }`}
            >
              {clock(x)}
              {mine ? <span className="font-normal text-ink-2">· {t('linkedEdit.thisOne')}</span> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
