import type { CircleDetail } from '@/api/circleMembers';
import type { EmergencyInfo } from '@/api/emergencyInfo';
import type { AdherencePeriod } from '@/api/medicationConfirmations';
import { queryKeys } from '@/lib/queryKeys';
import {
  addDaysToDateString,
  CARE_SUMMARY_MEDICATION_LOOKBACK_DAYS,
} from '@/pdf/shared/medicationSelection';

/**
 * Pure rules of the unified "Report for the doctor" (docs/plans/unified-doctor-report.md): the
 * period list, the pre-ticks per entry point and the shape of the
 * medication-window query shared with Emergency info. No React, no requests.
 */

// ---------------------------------------------------------------------------
// Period
// ---------------------------------------------------------------------------

export const DOCTOR_REPORT_PERIODS: readonly AdherencePeriod[] = ['7d', '14d', '30d', '60d', '90d', 'all'];
export const DEFAULT_DOCTOR_REPORT_PERIOD: AdherencePeriod = '30d';

export function isDoctorReportPeriod(value: string): value is AdherencePeriod {
  return (DOCTOR_REPORT_PERIODS as readonly string[]).includes(value);
}

/** Days of a `Nd` period; null for "All time". */
export function periodDays(period: AdherencePeriod): number | null {
  return period === 'all' ? null : parseInt(period, 10);
}

/** The adherence-report request that covers the N days BEFORE a `Nd` period (`2N`); null for All time. */
export function widePeriodFor(period: AdherencePeriod): AdherencePeriod | null {
  const days = periodDays(period);
  return days === null ? null : (`${days * 2}d` as AdherencePeriod);
}

export interface DateWindow {
  from: string;
  to: string;
}

// The windows, the period line, the file-name suffix and the medication count are ONE definition shared with
// mobile: `@/pdf/shared/reportWindows` (reportVitalsWindow, reportNotesWindow, reportPeriodLine,
// reportHasPeriodSection, countPrintableMedications). Nothing here recomputes them.

// ---------------------------------------------------------------------------
// Sections, entry points, pre-ticks
// ---------------------------------------------------------------------------

export type DoctorReportSection =
  | 'about'
  | 'medications'
  | 'doses'
  | 'vitals'
  | 'visitNotes'
  | 'careNotes'
  | 'asNeededLog';

export type DoctorReportTicks = Record<DoctorReportSection, boolean>;

/** Where the page was opened from (`doctor_report_opened.from`; same enum as mobile). */
export type DoctorReportEntry = 'today' | 'meds_history' | 'emergency_icon';

export const DOCTOR_REPORT_ENTRIES: readonly DoctorReportEntry[] = [
  'today',
  'meds_history',
  'emergency_icon',
];

/** The `?from=` value an entry point sets. An unknown or missing value is the Emergency-info default. */
export function parseDoctorReportEntry(raw: string | null | undefined): DoctorReportEntry {
  return (DOCTOR_REPORT_ENTRIES as readonly (string | null | undefined)[]).includes(raw)
    ? (raw as DoctorReportEntry)
    : 'emergency_icon';
}

/** Spec section 3. Doses is pre-ticked from Today and Meds History, on a Premium circle only. */
export function doctorReportPreTicks(entry: DoctorReportEntry, premium: boolean): DoctorReportTicks {
  const fromMeds = entry === 'today' || entry === 'meds_history';
  return {
    about: true,
    medications: true,
    doses: fromMeds && premium,
    vitals: false,
    visitNotes: false,
    careNotes: false,
    asNeededLog: false,
  };
}

/** `/circles/:id/report?from=<entry>`. */
export function doctorReportPath(circleId: string, entry: DoctorReportEntry): string {
  return `/circles/${circleId}/report?from=${entry}`;
}

// ---------------------------------------------------------------------------
// Medication window (shared with Emergency info's Current medications)
// ---------------------------------------------------------------------------

/** The one events window the medication list needs. */
export interface CareSummaryEventsWindow {
  start_date: string;
  end_date: string;
  event_type: 'medication';
  /** Roster mode + the roots of ended/discontinued series, so a course ended with "This and future"
   *  reaches "Recently stopped" (mobile sends the same two flags). */
  includeDiscontinued: true;
  includeInactiveRoots: true;
  /** As-needed (PRN) medications live in their own bucket; the server hides them from a read that does not ask. */
  includeAsNeeded: true;
}

/** `today +/- 30` stepped as date STRINGS in the recipient's zone (never instant arithmetic, which drifts across DST). */
export function careSummaryEventsWindow(todayStr: string): CareSummaryEventsWindow {
  return {
    start_date: addDaysToDateString(todayStr, -CARE_SUMMARY_MEDICATION_LOOKBACK_DAYS),
    end_date: addDaysToDateString(todayStr, CARE_SUMMARY_MEDICATION_LOOKBACK_DAYS),
    event_type: 'medication',
    includeDiscontinued: true,
    includeInactiveRoots: true,
    includeAsNeeded: true,
  };
}

/**
 * Mobile's `['calendarEvents', circleId, params]` shape, NOT `queryKeys.calendarEventsRange` (the calendar's
 * unfiltered window: a medication-only response cached there would hand the calendar a page with every
 * appointment missing). Under the `calendarEvents(circleId)` prefix so every event write still invalidates it.
 */
export function careSummaryEventsKey(circleId: string, window: CareSummaryEventsWindow) {
  return [...queryKeys.calendarEvents(circleId), window] as const;
}

/**
 * The printed report shows the ONE list caregivers maintain (Edit medical info). `circle.recipient_conditions` is a
 * create-time field, a fallback only.
 */
export function resolveRecipientConditions(
  emergencyInfo: EmergencyInfo | null | undefined,
  circle: Pick<CircleDetail, 'recipient_conditions'>
): string[] | null {
  return (
    (emergencyInfo?.medical_conditions?.length
      ? emergencyInfo.medical_conditions
      : circle.recipient_conditions) || null
  );
}

/** Cache key of the period vitals read, under `queryKeys.vitals(circleId)` so every vitals write invalidates it. */
export function doctorReportVitalsKey(circleId: string, window: DateWindow) {
  return [...queryKeys.vitals(circleId), 'report', window] as const;
}
