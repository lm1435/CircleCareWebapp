import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar, Card } from '@/components/ui';
import { useHourCycle } from '@/hooks/useHourCycle';
import { formatTimeDisplay } from '@/utils/timezone';

/**
 * The shifts preview the paywall carries when a free owner opens locked Shifts (1.4.6, owner 12-05, option B):
 * the one-line sentence and a static three-row example (filled / filled / open). The title is the paywall
 * headline. Decorative sample, never real data. Mobile twin: ShiftsPaywallPreview.
 */
export function ShiftsPaywallPreview(): ReactElement {
  const { t } = useTranslation('shifts');
  // Example times in the viewer's own clock (12h / 24h) and language, never a hardcoded "8:00 AM".
  const hourCycle = useHourCycle();
  const clock = (hour: number) => formatTimeDisplay(hour, 0, hourCycle);

  const rows = [
    { name: t('teaser.morning'), time: t('teaser.morningTime', { start: clock(8), end: clock(14) }), who: t('teaser.personA'), open: false },
    { name: t('teaser.afternoon'), time: t('teaser.afternoonTime', { start: clock(14), end: clock(20) }), who: t('teaser.personB'), open: false },
    { name: t('teaser.night'), time: t('teaser.nightTime', { start: clock(20), end: clock(8) }), who: '', open: true },
  ];

  return (
    <div data-testid="shifts-paywall-preview-wrap" className="mt-3 flex flex-col gap-3">
      <p className="m-0 text-center text-base text-ink-2" data-testid="shifts-paywall-body">
        {t('teaser.description')}
      </p>
      {/* Decorative rows (hidden from AT); one description says what they show. */}
      <p className="sr-only">{t('teaser.previewA11y')}</p>
      <ul
        aria-hidden="true"
        data-testid="shifts-paywall-preview"
        className="m-0 flex list-none flex-col gap-2 p-0"
      >
        {rows.map((row) => (
          <Card
            as="li"
            key={row.name}
            variant="outlined"
            padding="none"
            className={`flex items-center gap-3 rounded-lg p-3 ${
              row.open ? 'border-line!' : 'border-moss-line! bg-moss-soft!'
            }`}
          >
            {row.open ? (
              <span
                // card-shell-ok: the empty avatar ring (a circle), not a card
                className="inline-flex h-9 w-9 shrink-0 rounded-full border-[1.5px] border-line bg-bg"
              />
            ) : (
              <Avatar name={row.who} size="sm" />
            )}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm font-semibold text-ink">{row.name}</span>
              <span className="text-xs text-ink-2">{row.time}</span>
            </span>
            <span className="text-xs text-ink-2">{row.open ? t('open') : row.who}</span>
          </Card>
        ))}
      </ul>
    </div>
  );
}
