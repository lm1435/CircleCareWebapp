import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getEvents, type CalendarEvent } from '@/api/calendarEvents';
import { getCareNotes } from '@/api/careNotes';
import { getCircleDetail, type CircleDetail } from '@/api/circleMembers';
import { getEmergencyInfo } from '@/api/emergencyInfo';
import { getEventNotesInRange } from '@/api/eventNotes';
import {
  getAdherenceReport,
  type AdherencePeriod,
  type AdherenceReport,
} from '@/api/medicationConfirmations';
import { getProviders, getProviderVisits } from '@/api/providers';
import { getVitals } from '@/api/vitals';
import { useToast } from '@/components/ui';
import { Analytics, type ExportFailureStage } from '@/lib/analytics';
import {
  careSummaryEventsKey,
  careSummaryEventsWindow,
  doctorReportVitalsKey,
  resolveRecipientConditions,
  widePeriodFor,
  type DoctorReportEntry,
  type DoctorReportTicks,
} from '@/lib/doctorReport';
import { queryClient } from '@/lib/queryClient';
import { queryKeys } from '@/lib/queryKeys';
import {
  buildAsNeededPrior,
  generateHealthSummaryHtml,
  healthSummaryFileTitle,
  type AsNeededPrior,
  type HealthSummaryLastVisit,
} from '@/pdf/healthSummaryPdf';
import { PrintError, printHtml } from '@/pdf/printHtml';
import { mapPdfKey } from '@/pdf/pdfEnv';
import { hasPrintableDoses } from '@/pdf/shared/healthSummaryTemplate';
import { selectCareSummaryMedications } from '@/pdf/shared/medicationSelection';
import { loadMoodSummary } from '@/pdf/shared/moodSummary';
import {
  reportHasPeriodSection,
  reportNotesWindow,
  reportPeriodLine,
  reportVitalsWindow,
} from '@/pdf/shared/reportWindows';
import type {
  CareSummaryCareNote,
  CareSummaryVisitNote,
  PdfMoodSummary,
  PdfVitalsSummary,
} from '@/pdf/shared/types';
import { computeVitalsSummary } from '@/pdf/shared/vitalsSummary';
import { useAuthStore } from '@/store/authStore';
import { getDateInTimezone } from '@/utils/timezone';

/**
 * Creates the unified "Report for the doctor" (web half; mobile twin: useDoctorReportExport).
 * docs/plans/unified-doctor-report.md sections 4, 5 and 8.
 *
 * FETCHES ONLY WHAT THE TICKED SECTIONS NEED. About reads emergency info; Current medications reads the
 * medication window; Doses reads the adherence report (plus, when the circle has an as-needed
 * medication and the period is not All time, ONE more request for the period before, `2N`); Vitals reads
 * vitals; the two notes sections read their own endpoints. An unticked section makes no request.
 * Everything goes through the singleton `queryClient.fetchQuery` under the keys the screens use, so
 * whatever the page already holds fresh (the circle, the medication window, the counts) is reused.
 *
 * WHAT BLOCKS AND WHAT DOES NOT. The circle, emergency info, the medication window and the adherence
 * report are load-bearing for the sections that were ticked: if one fails there is NO document, a toast,
 * `doctor_report_failed` (stage fetch, code FETCH_FAILED) and the page stays usable. Vitals, day ratings,
 * visit notes, daily care notes, the as-needed period before and the "last visit" cell are optional: a
 * failure leaves that part out, is returned in `skipped` (the page says so) and fires
 * `doctor_report_section_skipped`; the report is still created.
 *
 * Re-entry: a synchronous ref closes the window between a click and the committed `isCreating` state. No
 * state is written after unmount, and an unmounted page (the user left, or switched circle) never prints.
 *
 * PHI: nothing here is logged or tracked, not the HTML, not the title (it carries the care recipient's
 * name), not an error message. Failures reach analytics as `{stage, code}` only.
 */

export type DoctorReportSkipped = 'vitals' | 'day_ratings' | 'visit_notes' | 'care_notes';

export interface DoctorReportRequest {
  /** The EFFECTIVE ticks: locked, empty and unticked rows already false. */
  sections: DoctorReportTicks;
  period: AdherencePeriod;
  entry: DoctorReportEntry;
  /** The circle has a current as-needed medication (decides the `2N` request). */
  hasAsNeededMedication: boolean;
}

export interface DoctorReportResult {
  /** True once the print dialog was requested. */
  ok: boolean;
  /** Optional sections that could not be loaded and are not in the document. */
  skipped: DoctorReportSkipped[];
}

export interface UseDoctorReportExportResult {
  /** Never rejects. A call made while one is in flight resolves `{ ok: false, skipped: [] }` without doing anything. */
  createReport: (request: DoctorReportRequest) => Promise<DoctorReportResult>;
  isCreating: boolean;
}

const CIRCLE_DETAIL_STALE_MS = 60_000;
const REPORT_STALE_MS = 60_000;

function preparedByFromStore(): string | undefined {
  const user = useAuthStore.getState().user;
  if (!user) return undefined;
  return `${user.first_name || ''} ${user.last_name || ''}`.trim() || undefined;
}

function fetchReport(circleId: string, period: AdherencePeriod): Promise<AdherenceReport> {
  return queryClient.fetchQuery({
    queryKey: queryKeys.adherenceReport(circleId, period),
    queryFn: () => getAdherenceReport(circleId, period),
    staleTime: REPORT_STALE_MS,
  });
}

/** The newest past visit across the doctors that have any; null when none or on any failure. */
async function loadLastVisit(circleId: string): Promise<HealthSummaryLastVisit | null> {
  try {
    const providers = await queryClient.fetchQuery({
      queryKey: queryKeys.providersList(circleId, false),
      queryFn: () => getProviders(circleId),
    });
    const withVisits = providers.filter((p) => p.visit_count === undefined || p.visit_count > 0);
    const pages = await Promise.all(
      withVisits.map(async (p) => {
        try {
          const page = await getProviderVisits(circleId, p.id, { limit: 1 });
          const newest = page.visits[0];
          return newest ? { date: newest.scheduled_date, providerName: p.name } : null;
        } catch {
          return null;
        }
      })
    );
    let best: HealthSummaryLastVisit | null = null;
    for (const v of pages) if (v && (!best || v.date > best.date)) best = v;
    return best;
  } catch {
    return null;
  }
}

export function useDoctorReportExport(circleId: string): UseDoctorReportExportResult {
  const { t, i18n } = useTranslation('report');
  const { showToast } = useToast();
  const [isCreating, setIsCreating] = useState(false);

  // THE SYNCHRONOUS RE-ENTRANCY GUARD (same reasoning as `useGuardedSubmit`).
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const createReport = useCallback(
    async (request: DoctorReportRequest): Promise<DoctorReportResult> => {
      if (inFlightRef.current || !circleId) return { ok: false, skipped: [] };
      inFlightRef.current = true;
      setIsCreating(true);

      const { sections, period, entry } = request;
      const skipped: DoctorReportSkipped[] = [];
      const skip = (section: DoctorReportSkipped): void => {
        skipped.push(section);
        Analytics.doctorReportSectionSkipped(section, 'FETCH_FAILED');
      };
      const fail = (stage: ExportFailureStage, code: string): DoctorReportResult => {
        Analytics.doctorReportFailed({ stage, code });
        // Always the localised copy: never `err.message`, which can carry a URL with the circle id or the
        // document title with the recipient's name.
        showToast(t('error'), 'error');
        return { ok: false, skipped: [] };
      };

      try {
        // ---- 1. Load-bearing reads ---------------------------------------------------------------
        let circle: CircleDetail;
        try {
          circle = await queryClient.fetchQuery({
            queryKey: queryKeys.circleDetail(circleId),
            queryFn: () => getCircleDetail(circleId),
            staleTime: CIRCLE_DETAIL_STALE_MS,
          });
        } catch {
          return fail('fetch', 'FETCH_FAILED');
        }
        // NO time-zone fallback: "today" and every window are the care recipient's own date, so a zone that
        // is not resolved (a circle without one) creates nothing rather than a report for the wrong day.
        const tz = circle.care_recipient_timezone;
        if (!tz) return fail('fetch', 'NO_TIMEZONE');
        const todayStr = getDateInTimezone(tz);
        const needsReport = sections.doses || sections.asNeededLog;

        let emergencyInfo: Awaited<ReturnType<typeof getEmergencyInfo>> | null = null;
        let events: CalendarEvent[] | null = null;
        let report: AdherenceReport | null = null;
        try {
          [emergencyInfo, events, report] = await Promise.all([
            sections.about
              ? queryClient.fetchQuery({
                  queryKey: queryKeys.emergencyInfo(circleId),
                  queryFn: () => getEmergencyInfo(circleId),
                })
              : Promise.resolve(null),
            sections.medications
              ? queryClient.fetchQuery<CalendarEvent[]>({
                  queryKey: careSummaryEventsKey(circleId, careSummaryEventsWindow(todayStr)),
                  queryFn: () => getEvents(circleId, careSummaryEventsWindow(todayStr)),
                })
              : Promise.resolve(null),
            needsReport ? fetchReport(circleId, period) : Promise.resolve(null),
          ]);
        } catch {
          return fail('fetch', 'FETCH_FAILED');
        }

        const medications = events
          ? selectCareSummaryMedications(events, {
              todayStr,
              careRecipientTimezone: tz,
              getDateInTimezone,
            }).forExport
          : undefined;

        // ---- 2. Optional reads, concurrently, none ever blocking ---------------------------------
        // The earliest printed reading's recipient date (the "All time" period line starts there).
        let earliestVitalsDate: string | null = null;
        const vitalsPromise = async (): Promise<PdfVitalsSummary[] | undefined> => {
          if (!sections.vitals) return undefined;
          try {
            // The SAME window the page's count used, with or without Doses ticked (a reading taken today prints).
            const window = reportVitalsWindow(period, todayStr);
            const vitals = await queryClient.fetchQuery({
              queryKey: doctorReportVitalsKey(circleId, window),
              queryFn: () => getVitals(circleId, window),
              staleTime: REPORT_STALE_MS,
            });
            for (const v of vitals) {
              const day = getDateInTimezone(tz, new Date(v.recorded_at));
              if (!earliestVitalsDate || day < earliestVitalsDate) earliestVitalsDate = day;
            }
            return vitals.length > 0
              ? computeVitalsSummary(vitals, (key) => i18n.t(mapPdfKey(key)))
              : undefined;
          } catch {
            skip('vitals');
            return undefined;
          }
        };

        const moodPromise = async (): Promise<PdfMoodSummary | undefined> => {
          if (!sections.doses || !report) return undefined;
          let failed = false;
          const mood = await loadMoodSummary(
            async (from, to) => {
              try {
                return (await getCareNotes(circleId, { from, to })).notes;
              } catch (err) {
                failed = true;
                throw err;
              }
            },
            report.start_date,
            report.end_date
          );
          // `undefined` without a failure is by design (a window longer than about two years skips the section).
          if (failed) skip('day_ratings');
          return mood;
        };

        const priorPromise = async (): Promise<AsNeededPrior | null> => {
          const wide = widePeriodFor(period);
          if (!sections.doses || !report || !wide || !request.hasAsNeededMedication) return null;
          try {
            const wideReport = await fetchReport(circleId, wide);
            return buildAsNeededPrior(wideReport, report.start_date, tz);
          } catch {
            // The period-before column is simply left out (and counted, not shown on the page).
            Analytics.doctorReportSectionSkipped('as_needed_prior', 'FETCH_FAILED');
            return null;
          }
        };

        const visitNotesPromise = async (): Promise<CareSummaryVisitNote[] | undefined> => {
          if (!sections.visitNotes) return undefined;
          const window = { ...reportNotesWindow(period, todayStr), event_type: 'appointment' as const };
          try {
            const items = await queryClient.fetchQuery({
              queryKey: queryKeys.eventNotesRange(circleId, window),
              queryFn: () => getEventNotesInRange(circleId, window),
            });
            return items.map((n) => ({
              date: n.event.scheduled_date,
              eventTitle: n.event.title,
              authorFirstName: n.author.first_name,
              body: n.body,
            }));
          } catch {
            skip('visit_notes');
            return undefined;
          }
        };

        const careNotesPromise = async (): Promise<CareSummaryCareNote[] | undefined> => {
          if (!sections.careNotes) return undefined;
          const window = reportNotesWindow(period, todayStr);
          try {
            const response = await queryClient.fetchQuery({
              queryKey: queryKeys.careNotesRange(circleId, window),
              queryFn: () => getCareNotes(circleId, window),
            });
            return response.notes.map((n) => ({
              date: n.note_date,
              authorFirstName: n.author?.first_name ?? null,
              body: n.body,
              mood: n.mood,
            }));
          } catch {
            skip('care_notes');
            return undefined;
          }
        };

        const [vitalsData, moodSummary, asNeededPrior, visitNotes, careNotes, lastVisit] =
          await Promise.all([
            vitalsPromise(),
            moodPromise(),
            priorPromise(),
            visitNotesPromise(),
            careNotesPromise(),
            sections.about ? loadLastVisit(circleId) : Promise.resolve(null),
          ]);

        // The user left (or switched circle) while this was loading: nothing is printed over wherever they are.
        if (!mountedRef.current) return { ok: false, skipped };

        // ---- 3. Render + print. Anything from here on is a print failure -------------------------
        try {
          const html = generateHealthSummaryHtml({
            recipientName: circle.recipient_name,
            recipientDob: circle.recipient_dob || null,
            recipientConditions: resolveRecipientConditions(emergencyInfo, circle),
            careRecipientTimezone: tz,
            preparedBy: preparedByFromStore(),
            sections,
            // One period line, from the shared rule (the report's own dates when doses are in, else the window).
            period:
              reportPeriodLine({
                sections,
                period,
                today: todayStr,
                reportDates: report ? { startDate: report.start_date, endDate: report.end_date } : null,
                earliestVitalsDate,
              }) ?? undefined,
            emergencyInfo,
            medications,
            lastVisit,
            report,
            asNeededPrior,
            moodSummary,
            vitalsData,
            visitNotes,
            careNotes,
          });

          await printHtml({
            html,
            title: healthSummaryFileTitle(
              circle.recipient_name,
              reportHasPeriodSection(sections) ? period : undefined
            ),
          });

          // What PRINTED, not what was ticked: a section that was left out (a failed read) or had nothing
          // to print is false, so `section_count` is what the document really holds. The as-needed log is
          // not counted.
          Analytics.doctorReportCreated(circleId, {
            period,
            about: sections.about,
            medications: sections.medications,
            doses: sections.doses && hasPrintableDoses(report),
            vitals: sections.vitals && (vitalsData?.length ?? 0) > 0,
            visitNotes: sections.visitNotes && (visitNotes?.length ?? 0) > 0,
            careNotes: sections.careNotes && (careNotes?.length ?? 0) > 0,
            hasMoodSummary: moodSummary !== undefined,
            from: entry,
          });
          return { ok: true, skipped };
        } catch (err) {
          return fail(
            err instanceof PrintError && err.code === 'PRINT_TIMEOUT' ? 'timeout' : 'print',
            err instanceof PrintError ? err.code : 'RENDER_FAILED'
          );
        }
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) setIsCreating(false);
      }
    },
    [circleId, t, i18n, showToast]
  );

  return { createReport, isCreating };
}
