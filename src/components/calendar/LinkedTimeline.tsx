import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { LinkedTimelineItem } from '@/utils/linkedMedicationEdit';

/**
 * The "Times" TIMELINE of the edit question (owner approval 2026-12-06, mock edit-times-v5): a moss dot and line, one
 * row per linked time, the time only. Only the opened time's row differs, and only when its time changed: old time
 * struck through, then the new one, with a small "this one" pill. Mobile `DialogTimeline` draws the same.
 */
export function LinkedTimeline({ items }: { items: readonly LinkedTimelineItem[] }): ReactElement {
  const { t } = useTranslation('calendar');
  const last = items.length - 1;
  return (
    <div>
      <h3 className="m-0 mb-1 text-xs font-semibold uppercase tracking-wider text-ink-3">{t('linkedEdit.timesLabel')}</h3>
      <ol className="m-0 list-none p-0" data-testid="linked-timeline">
        {items.map((x, i) => (
          <li
            key={x.rootId}
            data-testid="linked-timeline-row"
            data-this-one={x.mine || undefined}
            className="relative flex items-stretch pl-5"
          >
            <span aria-hidden="true" className="absolute left-0 top-0 h-full w-5">
              <span
                className={`absolute left-[4px] w-0.5 bg-moss/35 ${i === 0 ? 'top-1/2' : 'top-0'} ${i === last ? 'bottom-1/2' : 'bottom-0'}`}
              />
              <span
                className={`absolute left-0 top-1/2 -mt-[5px] h-2.5 w-2.5 rounded-full border-2 border-moss ${
                  x.mine ? 'bg-moss' : 'bg-card'
                }`}
              />
            </span>
            <div
              className={`flex flex-1 items-center justify-between gap-2 py-3 ${i > 0 ? 'border-t border-line' : ''}`}
            >
              <span className="text-base font-semibold tabular-nums text-ink">
                {x.from ? (
                  <>
                    <span aria-hidden="true">
                      <del className="font-normal text-ink-3" data-testid="linked-timeline-old">
                        {x.from}
                      </del>
                      <span className="font-normal text-ink-3"> → </span>
                    </span>
                    <span className="sr-only">{t('linkedEdit.changeA11y', { from: x.from, to: x.label })}</span>
                    <span aria-hidden="true">{x.label}</span>
                  </>
                ) : (
                  x.label
                )}
              </span>
              {x.mine ? (
                <span
                  data-testid="linked-timeline-this-one"
                  className="shrink-0 rounded-full border border-moss bg-moss-soft px-2 py-px text-xs font-semibold uppercase tracking-wide text-moss-deep"
                >
                  {t('linkedEdit.thisOne')}
                </span>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
