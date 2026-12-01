/**
 * SHARED SOURCE — canonical copy. Mirrored byte-for-byte to webapp/src/pdf/shared/
 * by mobile/scripts/sync-pdf-shared.sh; a webapp test fails on drift. Platform-pure: no
 * imports outside this folder except `import type`. Edit HERE, then run the sync
 * script.
 */
import type { PdfAdherenceReportTimeBreakdown } from './types';

/**
 * The app's own four day parts, for the Health summary's "By time of day".
 *
 *   morning   05:00 - 10:59
 *   midday    11:00 - 15:59
 *   evening   16:00 - 20:59
 *   bedtime   21:00 - 04:59   (wraps midnight)
 *
 * IDENTICAL to `mobile/src/utils/medDayParts.ts` and `webapp/src/lib/medTimeOfDay.ts`
 * (a mobile test pins the boundaries against `medDayParts`). Every boundary falls on
 * the hour, which is why the backend's per-HOUR `time_breakdown` slots sum exactly
 * into these buckets with no new request.
 *
 * Input is the recipient's naive wall clock ("HH:MM"), so there is no Date maths and
 * the device zone cannot move a dose between parts.
 */
export type DayPartKey = 'morning' | 'midday' | 'evening' | 'bedtime';

/** Display order, earliest part of the day first (also the tie-break order of rule R1). */
export const DAY_PART_KEYS: readonly DayPartKey[] = ['morning', 'midday', 'evening', 'bedtime'];

/**
 * First hour of each part and the clock range it covers, for the "5:00 AM to 10:59 AM"
 * caption. `endHour`/`endMinute` is the LAST minute inside the part.
 */
export const DAY_PART_RANGES: Record<
  DayPartKey,
  { startHour: number; endHour: number; endMinute: number }
> = {
  morning: { startHour: 5, endHour: 10, endMinute: 59 },
  midday: { startHour: 11, endHour: 15, endMinute: 59 },
  evening: { startHour: 16, endHour: 20, endMinute: 59 },
  bedtime: { startHour: 21, endHour: 4, endMinute: 59 },
};

/** The day part an "HH:MM[:SS]" time belongs to, or null when it is not a valid time. */
export function dayPartOfTime(time: string | null | undefined): DayPartKey | null {
  if (!time) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(time.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (!Number.isInteger(hour) || hour > 23 || !Number.isInteger(minute) || minute > 59) return null;
  if (hour >= 21 || hour < 5) return 'bedtime';
  if (hour >= 16) return 'evening';
  if (hour >= 11) return 'midday';
  return 'morning';
}

export interface DayPartBucket {
  part: DayPartKey;
  scheduled: number;
  taken: number;
  notMarked: number;
  skipped: number;
  /** Whole percent, taken / scheduled, rounded like the backend's `rateOf`; 0 when nothing scheduled. */
  rate: number;
}

/** Whole-percent rate, the backend's rounding. */
export function percentOf(taken: number, total: number): number {
  return total > 0 ? Math.round((taken / total) * 100) : 0;
}

/**
 * Sum the report's hour slots into the four day parts. Always returns all four buckets in
 * display order (a part with no doses has `scheduled: 0`); callers decide whether to print
 * empty ones.
 *
 * A slot whose time is not parseable is NOT counted anywhere (a dose with no scheduled time
 * has no slot at all in the backend's breakdown), so the buckets can total LESS than the
 * report's `total_scheduled`. That gap is deliberately never printed or "fixed".
 *
 * Skipped is derived PER SLOT the way the existing time table derives it (total - taken - not
 * marked, never below 0, the backend does not send it per slot) and then summed, so the buckets
 * total exactly what the slots total.
 */
export function computeDayPartBuckets(
  slots: ReadonlyArray<Pick<PdfAdherenceReportTimeBreakdown, 'time' | 'taken' | 'not_marked' | 'total'>>
): DayPartBucket[] {
  const acc: Record<DayPartKey, { scheduled: number; taken: number; notMarked: number; skipped: number }> = {
    morning: { scheduled: 0, taken: 0, notMarked: 0, skipped: 0 },
    midday: { scheduled: 0, taken: 0, notMarked: 0, skipped: 0 },
    evening: { scheduled: 0, taken: 0, notMarked: 0, skipped: 0 },
    bedtime: { scheduled: 0, taken: 0, notMarked: 0, skipped: 0 },
  };
  for (const slot of slots) {
    const part = dayPartOfTime(slot.time);
    if (!part) continue;
    acc[part].scheduled += slot.total;
    acc[part].taken += slot.taken;
    acc[part].notMarked += slot.not_marked;
    acc[part].skipped += Math.max(0, slot.total - slot.taken - slot.not_marked);
  }
  return DAY_PART_KEYS.map((part) => {
    const a = acc[part];
    return {
      part,
      scheduled: a.scheduled,
      taken: a.taken,
      notMarked: a.notMarked,
      skipped: a.skipped,
      rate: percentOf(a.taken, a.scheduled),
    };
  });
}
