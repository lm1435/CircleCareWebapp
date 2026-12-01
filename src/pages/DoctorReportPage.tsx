import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { getVitals } from '@/api/vitals';
import type { AdherencePeriod } from '@/api/medicationConfirmations';
import { PageMasthead } from '@/components/layout/PageMasthead';
import { Button, Card, Eyebrow, Icon, Sheet, Skeleton, Text, Toggle } from '@/components/ui';
import { useAdherenceReport } from '@/hooks/useMedConfirmation';
import { useCareNotes } from '@/hooks/useCareNotes';
import { useCircle } from '@/hooks/useCircle';
import { useDoctorReportExport, type DoctorReportSkipped } from '@/hooks/useDoctorReportExport';
import { useEmergencyMedications } from '@/hooks/useEmergencyMedications';
import { useEventNotesRange } from '@/hooks/useEventNotes';
import { useKeyboardOpen } from '@/hooks/useKeyboardOpen';
import { usePremiumGate } from '@/hooks/usePremiumGate';
import { Analytics } from '@/lib/analytics';
import {
  DEFAULT_DOCTOR_REPORT_PERIOD,
  DOCTOR_REPORT_PERIODS,
  doctorReportPreTicks,
  doctorReportVitalsKey,
  isDoctorReportPeriod,
  parseDoctorReportEntry,
  type DoctorReportEntry,
  type DoctorReportSection,
  type DoctorReportTicks,
} from '@/lib/doctorReport';
import { hasPrintableDoses } from '@/pdf/shared/healthSummaryTemplate';
import {
  countPrintableMedications,
  reportNotesWindow,
  reportVitalsWindow,
} from '@/pdf/shared/reportWindows';
import { getDateInTimezone } from '@/utils/timezone';

/**
 * "Report for the doctor": ONE page where the user ticks what goes into ONE PDF (the unified Health summary;
 * docs/plans/unified-doctor-report.md). Mobile twin: DoctorReportScreen. Route `/circles/:circleId/report?from=`.
 *
 * ENTRY POINTS set `?from=` (today, meds_history, emergency_icon) and with it the pre-ticks (spec section 3); a
 * missing or unknown value is the Emergency-info default (About + Current medications). Nothing is remembered
 * between openings.
 *
 * TIERS. Doses taken, Vitals and the As-needed dose log are Premium AT THE CIRCLE LEVEL, the same check the
 * History hero used: `isPremiumCircle` (false for a view-only seat, even when the owner pays). Where it does not
 * apply the rows stay visible with a quiet lock and the word Premium in place of the switch; activating one (or
 * "See Premium") does exactly what the History link did: the owner is offered the upgrade, everyone else gets the
 * owner-only notice, a view-only seat the seat notice (`usePremiumGate('feature', { circleId })`). Nothing is
 * created and no `doctor_report_created` fires. Everything else is free for every role, view-only included. A
 * lapsed circle (the owner's subscription ended) reads as a free circle here, exactly as the History link did.
 *
 * A ROW WITH NOTHING TO PRINT says so in its second line and cannot be switched on (Doses with no scheduled
 * doses, Vitals with no readings, a notes row with none in the period, the as-needed log with no doses).
 * Current medications with none on file stays tickable (the document states "No current medications").
 */

const EMPTY_ROWS: readonly DoctorReportSection[] = [];

/**
 * One row's state. `loading`: its count has not answered (no count line, never the label repeated). `ready`:
 * a real count. `empty`: nothing to print (cannot be on). `failed`: the COUNT read failed (the line says so);
 * the row stays tickable because Create reads the data again. `locked`: Premium row without Premium.
 */
type RowState = 'ready' | 'loading' | 'empty' | 'failed' | 'locked';

function queryRowState(
  q: { isSuccess: boolean; isError?: boolean; isPlaceholderData?: boolean },
  empty: boolean
): RowState {
  // A placeholder (the previous window's rows while a new period loads) is not an answer yet.
  if (q.isSuccess && !q.isPlaceholderData) return empty ? 'empty' : 'ready';
  return q.isError ? 'failed' : 'loading';
}

function backPathFor(circleId: string, entry: DoctorReportEntry): string {
  const base = `/circles/${circleId}`;
  if (entry === 'today') return base;
  if (entry === 'meds_history') return `${base}/meds?tab=history`;
  return `${base}/emergency`;
}

export default function DoctorReportPage(): ReactElement {
  const { circleId = '' } = useParams<{ circleId: string }>();
  const [search] = useSearchParams();
  const entry = parseDoctorReportEntry(search.get('from'));
  const { t } = useTranslation(['report', 'common']);
  const circle = useCircle(circleId);
  const back = backPathFor(circleId, entry);

  if (circle.isLoading || (!circle.circle && !circle.isError)) {
    return (
      <section className="mx-auto max-w-2xl pb-8">
        <PageMasthead section="" tone="moss" title={t('report:title')} backTo={back} />
        <div role="status" aria-live="polite" className="mx-5">
          <span className="sr-only">{t('common:loading')}</span>
          <Card>
            <Skeleton className="h-5 w-1/3 max-w-48" />
            <Skeleton className="mt-4 h-11 w-full" />
            <Skeleton className="mt-4 h-11 w-full" />
          </Card>
        </div>
      </section>
    );
  }
  if (circle.isError || !circle.circle) {
    return (
      <section className="mx-auto max-w-2xl pb-8">
        <PageMasthead section="" tone="moss" title={t('report:title')} backTo={back} />
        <Card className="mx-5 text-center">
          <p className="m-0 font-medium text-ink" data-testid="report-load-error">
            {t('report:loadError')}
          </p>
          <Button variant="ghost" className="mt-4" onClick={() => circle.refetch()}>
            {t('common:retry')}
          </Button>
        </Card>
      </section>
    );
  }
  return <ReportForm circleId={circleId} entry={entry} back={back} />;
}

function ReportForm({
  circleId,
  entry,
  back,
}: {
  circleId: string;
  entry: DoctorReportEntry;
  back: string;
}): ReactElement {
  const { t } = useTranslation(['report', 'meds']);
  const { circle, isPremiumCircle, viewOnly, viewerRole } = useCircle(circleId);
  // The recipient's OWN zone. `useCircle().timezone` falls back to America/New_York; the report has no
  // fallback (a wrong zone means a wrong "today"), so without one nothing is counted and nothing is created.
  const timezone = circle?.care_recipient_timezone || null;
  const { promptUpgrade } = usePremiumGate('feature', { circleId });
  const { createReport, isCreating } = useDoctorReportExport(circleId);
  const premium = isPremiumCircle;
  const recipientName = circle?.recipient_name ?? '';
  const firstName = recipientName.trim().split(/\s+/)[0] || recipientName;

  // doctor_report_opened: once per opening.
  const openedRef = useRef(false);
  useEffect(() => {
    if (openedRef.current) return;
    openedRef.current = true;
    Analytics.doctorReportOpened({ from: entry, role: viewerRole, premium, viewOnly });
  }, [entry, viewerRole, premium, viewOnly]);

  // What the user WANTS ticked. What is actually printed is derived below (locked and empty rows never count).
  const [wanted, setWanted] = useState<DoctorReportTicks>(() => doctorReportPreTicks(entry, premium));
  const [period, setPeriod] = useState<AdherencePeriod>(DEFAULT_DOCTOR_REPORT_PERIOD);
  const [skipped, setSkipped] = useState<DoctorReportSkipped[]>([]);

  const todayStr = timezone ? getDateInTimezone(timezone) : null;

  // ---- What each row will contain (counts), all read-only and shared with the export through the cache ----
  const meds = useEmergencyMedications(circleId, timezone);
  // The rows the Current medications table will print (recently stopped are not counted).
  const medCount = todayStr ? countPrintableMedications(meds.forExport, todayStr) : 0;

  const reportQuery = useAdherenceReport(circleId, period, { enabled: premium && !!timezone });
  const doseTotal = reportQuery.data?.summary?.total_scheduled ?? 0;
  const dosesPrintable = reportQuery.isSuccess && hasPrintableDoses(reportQuery.data);
  const asNeededTotal = (reportQuery.data?.as_needed?.medications ?? []).reduce(
    (sum, m) => sum + (m.doses?.length ?? 0),
    0
  );

  // The SAME window the export reads (today included), so a count here is what the PDF holds.
  const vitalsWindow = todayStr ? reportVitalsWindow(period, todayStr) : null;
  const vitalsQuery = useQuery({
    queryKey: doctorReportVitalsKey(circleId, vitalsWindow ?? { from: '', to: '' }),
    queryFn: () => getVitals(circleId, vitalsWindow!),
    enabled: premium && !!circleId && vitalsWindow !== null,
    staleTime: 60_000,
  });
  const vitalReadings = vitalsQuery.data?.length ?? 0;
  const vitalTypeCount = vitalsQuery.data ? new Set(vitalsQuery.data.map((v) => v.vital_type)).size : 0;

  const notesWindow = todayStr ? reportNotesWindow(period, todayStr) : null;
  const visitQuery = useEventNotesRange(
    circleId,
    notesWindow ? { ...notesWindow, event_type: 'appointment' } : undefined
  );
  const careQuery = useCareNotes(circleId, notesWindow ?? undefined);
  const visitCount = visitQuery.data?.length ?? 0;
  const careCount = careQuery.data?.notes.length ?? 0;

  // ---- Row state ----
  const states: Record<DoctorReportSection, RowState> = {
    about: 'ready',
    medications: 'ready',
    doses: premium ? queryRowState(reportQuery, !dosesPrintable) : 'locked',
    vitals: premium ? queryRowState(vitalsQuery, vitalReadings === 0) : 'locked',
    asNeededLog: premium ? queryRowState(reportQuery, asNeededTotal === 0) : 'locked',
    visitNotes: queryRowState(visitQuery, visitCount === 0),
    careNotes: queryRowState(careQuery, careCount === 0),
  };
  const locked: readonly DoctorReportSection[] = premium ? EMPTY_ROWS : ['doses', 'vitals', 'asNeededLog'];
  const emptyRows = (Object.keys(states) as DoctorReportSection[]).filter((k) => states[k] === 'empty');
  const emptyKey = emptyRows.join(',');
  const hasAsNeededMedication = meds.asNeeded.length > 0;

  const effective = useMemo<DoctorReportTicks>(() => {
    const on = (id: DoctorReportSection): boolean =>
      wanted[id] && !locked.includes(id) && !emptyRows.includes(id);
    return {
      about: on('about'),
      medications: on('medications'),
      doses: on('doses'),
      vitals: on('vitals'),
      visitNotes: on('visitNotes'),
      careNotes: on('careNotes'),
      asNeededLog: on('asNeededLog') && hasAsNeededMedication,
    };
    // `locked` is derived from `premium` alone; `emptyRows` from `emptyKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, premium, emptyKey, hasAsNeededMedication]);

  const anythingPrintable =
    effective.about ||
    effective.medications ||
    effective.doses ||
    effective.vitals ||
    effective.visitNotes ||
    effective.careNotes ||
    effective.asNeededLog;

  const flip = (id: DoctorReportSection) => (value: boolean) => {
    setSkipped([]);
    setWanted((prev) => ({ ...prev, [id]: value }));
  };

  const onLocked = (section: 'doses' | 'vitals' | 'link'): void => {
    Analytics.doctorReportLockedTapped(section, viewerRole);
    promptUpgrade();
  };

  const handleCreate = async (): Promise<void> => {
    // No zone, no report: every window is the recipient's own date (there is no default zone).
    if (isCreating || !anythingPrintable || !timezone) return;
    setSkipped([]);
    const result = await createReport({ sections: effective, period, entry, hasAsNeededMedication });
    setSkipped(result.skipped);
  };

  // Literal keys so the translation-key audit resolves each one.
  const skippedLabel: Record<DoctorReportSkipped, string> = {
    vitals: t('report:section.vitals'),
    day_ratings: t('report:dayRatings'),
    visit_notes: t('report:section.visitNotes'),
    care_notes: t('report:section.careNotes'),
  };
  const periodOptions = DOCTOR_REPORT_PERIODS.map((value) => ({ value, label: periodLabel(value, t) }));

  /** The count line of a notes row: none while loading, "Couldn't load" when the count read failed. */
  const notesHint = (id: 'visitNotes' | 'careNotes'): string | undefined => {
    const state = states[id];
    if (state === 'failed') return t('report:count.error');
    if (state === 'empty') return t('report:count.none');
    if (state !== 'ready') return undefined;
    return id === 'visitNotes'
      ? t('report:count.visitNotes', { count: visitCount })
      : t('report:count.careNotes', { count: careCount });
  };

  const rows: Record<DoctorReportSection, RowModel> = {
    about: {
      label: t('report:section.about', { name: firstName }),
      hint: t('report:section.aboutHint'),
    },
    medications: {
      label: t('report:section.meds'),
      hint: meds.isLoading
        ? t('report:section.medsHint')
        : medCount === 0
          ? t('report:empty.meds')
          : t('report:count.meds', { count: medCount }),
    },
    doses: {
      label: t('report:section.doses'),
      hint:
        states.doses === 'empty'
          ? t('report:empty.doses')
          : states.doses === 'failed'
            ? t('report:count.error')
            : states.doses === 'ready' && reportQuery.data
              ? t('report:count.doses', {
                  rate: Math.round(Number(reportQuery.data.summary.adherence_rate) || 0),
                  count: doseTotal,
                })
              : t('report:section.dosesHint'),
    },
    vitals: {
      label: t('report:section.vitals'),
      hint:
        states.vitals === 'empty'
          ? t('report:empty.vitals')
          : states.vitals === 'failed'
            ? t('report:count.error')
            : states.vitals === 'ready'
              ? t('report:count.vitals', {
                  types: t('report:count.vitalTypes', { count: vitalTypeCount }),
                  readings: t('report:count.readings', { count: vitalReadings }),
                })
              : t('report:section.vitalsHint'),
    },
    asNeededLog: {
      label: t('report:section.asNeededLog'),
      hint:
        states.asNeededLog === 'empty'
          ? t('report:empty.asNeededLog')
          : t('report:section.asNeededLogHint'),
    },
    visitNotes: {
      label: t('report:section.visitNotes'),
      hint: notesHint('visitNotes'),
    },
    careNotes: {
      label: t('report:section.careNotes'),
      hint: notesHint('careNotes'),
    },
  };

  const renderRow = (id: DoctorReportSection, lockSection?: 'doses' | 'vitals'): ReactElement => {
    const row = rows[id];
    if (locked.includes(id) && lockSection) {
      return (
        <LockedRow
          key={id}
          testId={`report-row-${id}`}
          label={row.label}
          hint={row.hint}
          a11yLabel={t('report:premiumLocked', { section: row.label })}
          badge={t('report:premiumBadge')}
          onActivate={() => onLocked(lockSection)}
        />
      );
    }
    const isEmpty = states[id] === 'empty';
    return (
      <li key={id} data-testid={`report-row-${id}`} className="border-t border-line-2 px-4 py-2 first:border-t-0">
        <Toggle
          compact
          checked={effective[id]}
          onChange={flip(id)}
          disabled={isEmpty}
          busy={isCreating}
          label={row.label}
          hint={row.hint}
        />
      </li>
    );
  };

  const footerRef = useRef<HTMLDivElement>(null);
  const pinned = usePinnedFooter(footerRef);
  const keyboardUp = useKeyboardOpen();
  // Pinned and the phone keyboard up: step out of the way, like the nav pill (never over a focused field).
  const hideForKeyboard = pinned && keyboardUp;

  return (
    <section className="mx-auto max-w-2xl pb-8" data-testid="doctor-report-page">
      <PageMasthead
        section={recipientName}
        tone="moss"
        title={t('report:title')}
        subtitle={t('report:intro')}
        backTo={back}
      />

      <div className="flex flex-col gap-6 px-5">
        {/* Period: ONE row, "Period" and the chosen value, that opens the native choices (a <select>:
            keyboard and screen readers get the platform's own listbox). Mobile's Period row, same words. */}
        <section aria-labelledby="report-period-heading" className="flex flex-col gap-2">
          <Sheet padding="sm" data-testid="report-period-card">
            <div className="relative flex min-h-[44px] items-center justify-between gap-3 px-2">
              <label id="report-period-heading" htmlFor="report-period" className="text-base font-medium text-ink">
                {t('report:period')}
              </label>
              <select
                id="report-period"
                data-testid="report-period"
                value={period}
                aria-disabled={isCreating ? true : undefined}
                onChange={(event) => {
                  // Busy: the change is dropped and React puts the controlled value back.
                  if (isCreating) return;
                  const value = event.target.value;
                  if (isDoctorReportPeriod(value)) {
                    setSkipped([]);
                    setPeriod(value);
                  }
                }}
                className={`min-h-[44px] min-w-0 cursor-pointer appearance-none rounded-md border-0 bg-transparent py-2 pl-3 pr-7 text-right text-base text-ink-2 ${isCreating ? 'cursor-not-allowed text-ink-3' : ''}`}
              >
                {periodOptions.map((option) => (
                  // Busy: every OTHER choice is unselectable, so the value cannot move (the select itself stays
                  // enabled so keyboard focus is not thrown to <body>, WCAG 2.4.3).
                  <option key={option.value} value={option.value} disabled={isCreating && option.value !== period}>
                    {option.label}
                  </option>
                ))}
              </select>
              <Icon
                name="chevron-down"
                size="inline"
                className="pointer-events-none absolute right-2 text-ink-2"
              />
            </div>
          </Sheet>
          <Text variant="caption" className="px-1" data-testid="report-period-note">
            {t('report:periodNote')}
          </Text>
        </section>

        <section aria-labelledby="report-include-heading" className="flex flex-col gap-2">
          <Eyebrow as="h2" id="report-include-heading" color="ink-2">
            {t('report:includeHeading')}
          </Eyebrow>
          <Sheet as="ul" className="m-0 list-none p-0" data-testid="report-include-card">
            {renderRow('about')}
            {renderRow('medications')}
            {renderRow('doses', 'doses')}
            {renderRow('vitals', 'vitals')}
            {/* The as-needed log exists only where the circle has an as-needed medication; it follows the doses tier. */}
            {hasAsNeededMedication ? renderRow('asNeededLog', 'doses') : null}
          </Sheet>
          {!premium ? (
            <p className="m-0 px-1 text-sm text-ink-3" data-testid="report-premium-caption">
              {t('report:premiumLine')}{' '}
              <button
                type="button"
                onClick={() => onLocked('link')}
                data-testid="report-see-premium"
                className="inline-flex min-h-[44px] cursor-pointer items-center border-0 bg-transparent p-0 text-sm font-semibold text-moss-deep underline underline-offset-2"
              >
                {t('report:premiumOwnerLink')}
              </button>
            </p>
          ) : null}
        </section>

        <section aria-labelledby="report-notes-heading" className="flex flex-col gap-2">
          <Eyebrow as="h2" id="report-notes-heading" color="ink-2">
            {t('report:notesHeading')}
          </Eyebrow>
          <Sheet as="ul" className="m-0 list-none p-0" data-testid="report-notes-card">
            {renderRow('visitNotes')}
            {renderRow('careNotes')}
          </Sheet>
        </section>

        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-2" data-testid="report-privacy">
            {t('report:privacy')
              .split(/\n\s*\n/)
              .map((paragraph, i) => (
                <p key={i} className="m-0 px-1 text-sm text-ink-3">
                  {paragraph}
                </p>
              ))}
          </div>
          {!anythingPrintable ? (
            <p id="report-nothing" className="m-0 px-1 text-sm text-ink-2" data-testid="report-nothing">
              {t('report:nothingToPrint')}
            </p>
          ) : null}
        </div>
        {/* Pinned footer: the status line and Create stay in view (phone widths: above the floating nav; xl: the
            page bottom). `sticky`, not `fixed`, so it sits in the page flow after the privacy text and the
            "nothing to print" reason and can never cover them. Falls back to scrolling with the content when
            it plus the nav would take over a third of the viewport (200% zoom, very large text). */}
        <div
          ref={footerRef}
          data-testid="report-footer"
          data-pinned={pinned ? 'true' : 'false'}
          aria-hidden={hideForKeyboard ? true : undefined}
          {...(hideForKeyboard ? ({ inert: '' } as Record<string, string>) : {})}
          className={`-mx-5 flex flex-col border-t border-line-2 bg-cream px-5 pb-3 pt-3 ${
            pinned
              ? 'sticky bottom-[calc(var(--nav-h,0px)+var(--nav-inset,0px))] z-20 transition-[opacity,visibility] duration-fast motion-reduce:transition-none xl:bottom-0'
              : ''
          } ${hideForKeyboard ? 'pointer-events-none invisible opacity-0' : ''}`}
        >
          {/* Always mounted, text only while there is something to say (WCAG 4.1.3). */}
          <p role="status" className="m-0 px-1 text-sm text-ink-2 [&:not(:empty)]:pb-2" data-testid="report-status">
            {isCreating ? t('report:generating') : ''}
          </p>
          <p role="status" className="m-0 px-1 text-sm text-ink-2 [&:not(:empty)]:pb-2" data-testid="report-left-out">
            {skipped.length > 0
              ? t('report:leftOut', { sections: skipped.map((s) => skippedLabel[s]).join(', ') })
              : ''}
          </p>
          {/* Busy, not natively disabled, while creating: focus stays on the button for the whole wait (WCAG 2.4.3). */}
          <Button
            variant="primary"
            fullWidth
            onClick={handleCreate}
            loading={isCreating}
            busy={isCreating}
            disabled={(!anythingPrintable || !timezone) && !isCreating}
            aria-describedby={!anythingPrintable ? 'report-nothing' : undefined}
            data-testid="report-create"
          >
            {t('report:create')}
          </Button>
        </div>
      </div>
    </section>
  );
}

/** The pinned footer may take at most this share of the viewport height, nav pill included. */
export const REPORT_FOOTER_MAX_SHARE = 1 / 3;

/**
 * Pinned unless footer + floating nav would exceed a third of the viewport (200% zoom, very large text, a short
 * landscape phone): then it scrolls with the content instead. The footer is `sticky`, so its height is the same
 * pinned or not and measuring it never flips the answer back and forth.
 */
function usePinnedFooter(ref: React.RefObject<HTMLElement | null>): boolean {
  const [pinned, setPinned] = useState(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = (): void => {
      const nav = document.querySelector<HTMLElement>('[data-testid="floating-nav"]');
      // (`offsetParent` is always null for a fixed box, so ask for `display`: the pill is `xl:hidden`.)
      const navRect = nav && window.getComputedStyle(nav).display !== 'none' ? nav.getBoundingClientRect() : null;
      // From the pill's top edge to the viewport bottom: the pill, its inset and the gap under it.
      const navTake = navRect ? Math.max(0, window.innerHeight - navRect.top) : 0;
      const take = el.offsetHeight + navTake;
      setPinned(take <= window.innerHeight * REPORT_FOOTER_MAX_SHARE);
    };
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [ref]);
  return pinned;
}

interface RowModel {
  label: string;
  hint: string | undefined;
}

function periodLabel(value: AdherencePeriod, t: (key: string) => string): string {
  switch (value) {
    case '7d':
      return t('meds:export.period7');
    case '14d':
      return t('meds:export.period14');
    case '30d':
      return t('meds:export.period30');
    case '60d':
      return t('meds:export.period60');
    case '90d':
      return t('meds:export.period90');
    default:
      return t('meds:export.allTime');
  }
}

/** A Premium row the viewer does not have: visible, quiet, the word Premium and a lock where the switch would be. */
function LockedRow({
  label,
  hint,
  a11yLabel,
  badge,
  onActivate,
  testId,
}: {
  label: string;
  hint: string | undefined;
  a11yLabel: string;
  badge: string;
  onActivate: () => void;
  testId: string;
}): ReactElement {
  return (
    <li className="border-t border-line-2 first:border-t-0" data-testid={testId}>
      <button
        type="button"
        aria-label={a11yLabel}
        onClick={onActivate}
        className="flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-4 border-0 bg-transparent px-4 py-3 text-left hover:bg-bg-2"
      >
        <span className="min-w-0 flex-1">
          <Text variant="label" as="span" className="block">
            {label}
          </Text>
          {hint ? (
            <Text variant="caption" as="span" className="block">
              {hint}
            </Text>
          ) : null}
        </span>
        <span aria-hidden="true" className="flex shrink-0 items-center gap-1 text-sm text-ink-3">
          <Icon name="lock-closed-outline" size="inline" />
          {badge}
        </span>
      </button>
    </li>
  );
}
