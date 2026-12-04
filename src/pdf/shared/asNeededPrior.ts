/**
 * SHARED SOURCE — canonical copy. Mirrored byte-for-byte to webapp/src/pdf/shared/
 * by mobile/scripts/sync-pdf-shared.sh; a webapp test fails on drift. Platform-pure: no
 * imports outside this folder except `import type`. Edit HERE, then run the sync
 * script.
 */
import type { PdfAdherenceReport } from './types';
import { addDaysToDateString } from './medicationSelection';

/**
 * As-needed doses in "the period before", for the Health summary's As-needed medications table.
 *
 * The adherence-report endpoint returns the as-needed doses of ONE window only. For the period
 * before, the caller makes ONE extra request, `adherence-report?period=2N` (N = days of the chosen
 * period, any `Nd` up to 365 is accepted), and hands that wider report here with the chosen
 * period's `start_date`. A dose counts as "before" when its `given_at` instant, read as a calendar
 * day in the RECIPIENT's zone, is earlier than the chosen period's start day. No backend change.
 * "All time" has no period before: the caller passes nothing and the template omits the column.
 */

/**
 * Which as-needed MEDICATION a row belongs to. An as-needed medication is one row (`event_id`), and
 * two added separately are independent even at the same name and dose (owner decision 2026-12-02),
 * so the id is the key whenever the backend sends it. Without one (an older caller) it falls back to
 * the lower-cased, whitespace-free name + dose, as before. The chosen period and the period before
 * come from the same endpoint, so both sides resolve the same way.
 */
export function asNeededKey(
  name: string | null | undefined,
  dosage: string | null | undefined,
  eventId?: string | null
): string {
  if (eventId) return `id:${eventId}`;
  const normalise = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, '').toLowerCase();
  return `${normalise(name)}|${normalise(dosage)}`;
}

export interface AsNeededPrior {
  /** First day of the window the counts cover, YYYY-MM-DD (the wide report's start). */
  startDate: string;
  /** Last day of the window: the day before the chosen period starts. */
  endDate: string;
  /** Doses given in the window, by {@link asNeededKey}. Only medications with at least one dose. */
  counts: Record<string, number>;
  /** Display name and dose per key, so a medication with doses only BEFORE the period can still be listed. */
  labels: Record<string, { name: string; dosage: string | null }>;
}

/** The part of the wide report this reads. */
export type AsNeededWideReport = Pick<PdfAdherenceReport, 'start_date' | 'as_needed'>;

/**
 * Count the as-needed doses of the wide (2N-day) report that fall before `periodStartDate`.
 * Returns null when there is no earlier window to describe (the wide report does not start
 * before the period), so the caller omits the column rather than printing an empty one.
 */
export function computeAsNeededPrior(
  wide: AsNeededWideReport | null | undefined,
  periodStartDate: string,
  timezone: string,
  getDateInTimezone: (tz: string, date?: Date) => string
): AsNeededPrior | null {
  if (!wide || !wide.start_date || !periodStartDate) return null;
  // A wide report whose as-needed sub-read failed (null/absent) says nothing about doses: no column,
  // never a column of zeros.
  if (!wide.as_needed) return null;
  if (!(wide.start_date < periodStartDate)) return null;

  const counts: Record<string, number> = {};
  const labels: Record<string, { name: string; dosage: string | null }> = {};
  for (const med of wide.as_needed?.medications ?? []) {
    const key = asNeededKey(med.medication_name, med.medication_dosage, med.event_id);
    for (const dose of med.doses ?? []) {
      const at = new Date(dose.given_at);
      if (Number.isNaN(at.getTime())) continue;
      const day = getDateInTimezone(timezone, at);
      if (day >= periodStartDate || day < wide.start_date) continue;
      counts[key] = (counts[key] ?? 0) + 1;
      if (!labels[key]) labels[key] = { name: med.medication_name, dosage: med.medication_dosage ?? null };
    }
  }
  return {
    startDate: wide.start_date,
    endDate: addDaysToDateString(periodStartDate, -1),
    counts,
    labels,
  };
}
