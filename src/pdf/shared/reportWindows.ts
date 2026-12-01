/**
 * SHARED SOURCE — canonical copy. Mirrored byte-for-byte to webapp/src/pdf/shared/
 * by mobile/scripts/sync-pdf-shared.sh; a webapp test fails on drift. Platform-pure: no
 * imports outside this folder except `import type`. Edit HERE, then run the sync
 * script.
 *
 * The windows and counts of the unified "Report for the doctor", ONE definition for the screen
 * rows, the export fetch and the printed period line, on both platforms.
 *
 * `period` is 'all' or '<N>d' (7d, 14d, 30d, 60d, 90d). `today` is ALWAYS the care recipient's
 * calendar day (YYYY-MM-DD in their zone), never the device's. All dates are YYYY-MM-DD strings,
 * stepped as strings (no instant maths).
 *
 * Exports (signatures):
 *   reportPeriodDays(period: string): number | null
 *     N for a named period, null for 'all' (or anything unparseable).
 *   reportVitalsWindow(period: string, today: string): { from: string; to: string }
 *     Named: today-N .. today (today INCLUDED). 'all': '2000-01-01' .. today. Same window
 *     whether or not Doses is ticked.
 *   reportNotesWindow(period: string, today: string): { from: string; to: string }
 *     today-min(N, 90) .. today; 'all' = 90 days.
 *   reportHasPeriodSection(sections: ReportPeriodSections): boolean
 *     doses || vitals || visitNotes || careNotes || asNeededLog.
 *   reportPeriodLine(input: {
 *       sections: ReportPeriodSections; period: string; today: string;
 *       reportDates?: { startDate: string; endDate: string } | null;
 *       earliestVitalsDate?: string | null }): { startDate: string; endDate: string } | null
 *     The dates printed under the name. null when no period section prints.
 *     Doses (or the as-needed log) ticked with a report => the report's own dates; else a named
 *     period => today-N .. today; "All time": vitals ticked => earliest printed reading .. today
 *     (null when unknown); otherwise notes => the 90-day notes window.
 *   countPrintableMedications(medications: PdfCalendarEvent[], today: string): number
 *     Rows of the Current medications table (recently-stopped items are not counted). Pass the
 *     same list the template prints (the export's selected medications).
 */
import type { PdfCalendarEvent } from './types';
import { addDaysToDateString } from './medicationSelection';
import { groupMedications } from './careSummaryTemplate';

/** Notes endpoints refuse a window over 92 days; the report caps notes at 90. */
export const REPORT_NOTES_MAX_DAYS = 90;
/** Start of an "All time" vitals read. */
export const REPORT_ALL_TIME_FROM = '2000-01-01';

/** The section flags that decide whether a period line prints (extra keys are ignored). */
export interface ReportPeriodSections {
  doses?: boolean;
  vitals?: boolean;
  visitNotes?: boolean;
  careNotes?: boolean;
  asNeededLog?: boolean;
}

export function reportPeriodDays(period: string): number | null {
  if (period === 'all') return null;
  const n = parseInt(period, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function reportVitalsWindow(period: string, today: string): { from: string; to: string } {
  const days = reportPeriodDays(period);
  return { from: days == null ? REPORT_ALL_TIME_FROM : addDaysToDateString(today, -days), to: today };
}

export function reportNotesWindow(period: string, today: string): { from: string; to: string } {
  const days = reportPeriodDays(period);
  const span = days == null ? REPORT_NOTES_MAX_DAYS : Math.min(days, REPORT_NOTES_MAX_DAYS);
  return { from: addDaysToDateString(today, -span), to: today };
}

export function reportHasPeriodSection(sections: ReportPeriodSections): boolean {
  return Boolean(
    sections.doses || sections.vitals || sections.visitNotes || sections.careNotes || sections.asNeededLog
  );
}

export function reportPeriodLine(input: {
  sections: ReportPeriodSections;
  period: string;
  today: string;
  /** The adherence report's own start/end dates, when one was fetched. */
  reportDates?: { startDate: string; endDate: string } | null;
  /** Date of the earliest vitals reading that prints (YYYY-MM-DD), for "All time" without doses. */
  earliestVitalsDate?: string | null;
}): { startDate: string; endDate: string } | null {
  const { sections, period, today, reportDates, earliestVitalsDate } = input;
  if (!reportHasPeriodSection(sections)) return null;
  // The report's own dates win: the doses/as-needed log are read over exactly that window.
  if ((sections.doses || sections.asNeededLog) && reportDates) return { ...reportDates };
  const days = reportPeriodDays(period);
  if (days != null) return { startDate: addDaysToDateString(today, -days), endDate: today };
  // "All time" from here on.
  if (sections.vitals) {
    return earliestVitalsDate ? { startDate: earliestVitalsDate, endDate: today } : null;
  }
  if (sections.visitNotes || sections.careNotes) {
    const w = reportNotesWindow(period, today);
    return { startDate: w.from, endDate: w.to };
  }
  return null;
}

export function countPrintableMedications(
  medications: PdfCalendarEvent[] | null | undefined,
  today: string
): number {
  return groupMedications(medications ?? [], today).filter((g) => !g.stopped).length;
}
