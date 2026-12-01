import type { ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Card, Eyebrow, Icon, Skeleton } from '@/components/ui';
import { useAdherenceReport } from '@/hooks/useMedConfirmation';
import { doctorReportPath } from '@/lib/doctorReport';
import { AdherenceRing } from './AdherenceRing';

/**
 * The History tab's hero (spec §6.4; mobile `renderAdherenceHero`): the 30-day
 * adherence percentage, its trend against the previous month, and a small
 * decorative radial dial — `Card elevated`, standard padding. Trimmed
 * 2026-11-08 (owner: "feels heavy"): "Last 30 days" neutral label, "57% taken",
 * moss ring, Export as a text link in the label row.
 *
 * "REPORT FOR THE DOCTOR" (docs/plans/unified-doctor-report.md; mock 4): its own FULL-WIDTH row under a
 * divider at the foot of the card, a plain link to `/circles/:id/report?from=meds_history` (the unified
 * report page, which holds the period, the sections and the Premium rules). It is reachable in every state
 * after loading, with or without doses, so a free circle and a brand-new one can still open the report
 * (About and Current medications are free for everyone). The hero itself has no Premium gate any more: the
 * page decides per row, and says why a row is locked.
 *
 * HIDDEN WHEN NOTHING WAS SCHEDULED. A "0% adherence" hero over a circle whose
 * medications were only added yesterday is a false accusation, not a statistic;
 * `HistoryList`'s empty state says the true thing instead.
 */

export interface AdherenceHeroProps {
  circleId: string;
}

export function AdherenceHero({ circleId }: AdherenceHeroProps): ReactElement | null {
  const { t } = useTranslation(['meds', 'report']);
  const query = useAdherenceReport(circleId, '30d');
  const reportRow = (
    <ReportLinkRow to={doctorReportPath(circleId, 'meds_history')} label={t('report:entryLink')} />
  );

  if (query.isPending) {
    return (
      <Card className="flex flex-col gap-2" aria-busy="true">
        <span className="sr-only">{t('adherence.loading')}</span>
        <Skeleton className="h-3 w-24" />
        <div className="flex items-center gap-3">
          <Skeleton className="h-11 w-11 rounded-full" />
          <Skeleton className="h-6 w-28" />
        </div>
      </Card>
    );
  }

  const summary = query.data?.summary;
  // No report (error, or a circle with no medications at all) and a report with
  // an empty denominator are the same thing to a reader: there is nothing to
  // report on yet. When the read ANSWERED (not a failure), say where the report
  // will be (owner 2026-11-30; mobile parity): a reader who came from Today's
  // "Report for the doctor" link is not left with a blank tab.
  if (!summary || summary.total_scheduled === 0) {
    return (
      <Card padding="none" className="overflow-hidden" data-testid="history-adherence-card">
        {query.isSuccess ? (
          <p className="m-0 px-5 py-4 text-sm text-ink-3" data-testid="history-report-empty">
            {t('adherence.emptyHint')}
          </p>
        ) : null}
        {reportRow}
      </Card>
    );
  }

  const rate = Math.round(summary.adherence_rate);
  const change = summary.trend_change ?? 0;

  // THE NUMBER DECIDES, NOT THE `trend` WORD.
  //
  // The backend calls anything inside ±5 points 'stable' while still sending
  // the real `trend_change` (backend/src/routes/medicationConfirmations.ts), so
  // keying off `trend` printed "Same as last month" over a genuine five-point
  // slide — the size of change a caregiver most needs to catch, because it is
  // the one that is still recoverable. Mobile shows the signed figure whenever
  // `trend_change !== 0` (MedicationHistoryScreen.tsx:1167) and this matches it;
  // "Same as last month" is reserved for an actual zero.
  //
  // The direction (arrow + colour) follows the SIGN for the same reason: a
  // 'stable' +5 has to read as the improvement it is.
  const improving = change > 0;
  const declining = change < 0;
  // PK25: the server says `trend_available: false` when either half of the 30 days had
  // nothing due (a new medication) -- there is no month to compare against, so NO trend row
  // at all (not even "Same as last month", which would be as false as a +80%). Absent on an
  // older server = available.
  const trendAvailable = summary.trend_available !== false;

  return (
    <>
      {/* Trimmed 2026-11-08 (owner: "feels heavy"; mobile renderAdherenceHero):
          neutral "Last 30 days" label, a small decorative moss ring, the number one size down
          with "taken" beside it. Screen readers get ONE sentence, then the trend, then the
          report link row. */}
      <Card padding="none" className="overflow-hidden" data-testid="history-adherence-card">
        <div className="p-5">
          <div className="flex min-w-0 flex-col gap-2" data-testid="history-adherence-summary">
          <p className="sr-only">
            {t('adherence.summary', { period: t('export.period30'), pct: rate })}
          </p>
          <Eyebrow aria-hidden="true">{t('export.period30')}</Eyebrow>
          <div className="flex items-center gap-3">
            <AdherenceRing rate={rate / 100} />
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className="m-0 flex flex-wrap items-baseline gap-x-1.5" aria-hidden="true">
                <span className="text-lg font-semibold tabular-nums leading-tight text-ink">{rate}%</span>
                <span className="text-sm text-ink-3">{t('adherence.taken')}</span>
              </p>

              {/* One row, three mutually exclusive shapes. `stable` says so in words
                  rather than showing a flat arrow nobody can read as "unchanged". */}
              {!trendAvailable ? null : improving || declining ? (
                // Owner 2026-11-09: neutral (text-ink-3, same as "taken") for up AND down.
                <p className="m-0 flex items-center gap-1 text-sm font-medium tabular-nums text-ink-3">
                  {/* The SOLID glyphs, matching mobile's `trending-up`/`trending-down`
                      (MedicationHistoryScreen.tsx) — `components/ui/iconNames.ts`
                      dropped the `-outline` spellings, which mobile never used. */}
                  <Icon name={improving ? 'trending-up' : 'trending-down'} size="inline" />
                  {t('adherence.vsLastMonth', {
                    sign: improving ? '+' : '-',
                    pct: Math.abs(change),
                  })}
                </p>
              ) : (
                <p className="m-0 flex items-center gap-1 text-sm font-medium text-ink-2">
                  {t('adherence.sameAsLastMonth')}
                </p>
              )}
            </div>
          </div>
          </div>
        </div>
        {reportRow}
      </Card>
    </>
  );
}

/** The card's foot: its own full-width row under a hairline divider, label left, chevron right. */
function ReportLinkRow({ to, label }: { to: string; label: string }): ReactElement {
  return (
    <Link
      to={to}
      data-testid="history-report-link"
      className="flex min-h-[52px] w-full items-center justify-between gap-3 border-t border-line-2 px-5 py-3 text-md font-semibold text-moss-deep no-underline hover:bg-bg-2"
    >
      <span className="min-w-0">{label}</span>
      <Icon name="chevron-forward" size="inline" />
    </Link>
  );
}
