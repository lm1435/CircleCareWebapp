import type { CalendarEvent } from '@/api/calendarEvents';

/**
 * THE PRIMARY DOSE WAS SAVED BUT ITS ID NEVER CAME BACK.
 *
 * Every extra dose time of a new medication points at the first row
 * (`refill_group_id`): that link is what makes the times ONE medication (owner
 * decision 2026-12-02). An extra time created without it is a separate
 * medication for ever: Delete, rename and Discontinue would act on a part of
 * what the caregiver entered. So an extra time is NEVER sent unlinked: when the
 * primary create answered without an id, the form first looks the row up, and
 * if it cannot name it with certainty it stops and raises the partial-save
 * warning (whose Retry looks again).
 *
 * "With certainty" = EXACTLY ONE medication series root in the fetched window
 * that matches the save on name, dose and time AND was created by this save
 * (not before it started, give or take clock skew). None, or more than one,
 * answers null: a guessed owner would merge two medications, which is worse
 * than a missing dose time the caregiver is told about.
 */
export interface PrimaryDoseFingerprint {
  /** `medication_name` (or `title`) of the saved payload. */
  name: string;
  dosage: string | null | undefined;
  /** `HH:MM[:SS]` the primary was saved at. */
  scheduledTime: string | null | undefined;
  /** `Date.now()` taken right before the primary create was sent. */
  savedAfterMs: number;
}

/** Device vs server clock difference tolerated when reading `created_at`. */
export const PRIMARY_RECOVERY_SKEW_MS = 2 * 60 * 1000;

/**
 * How many days past the saved start the lookup reads. The server may ROLL the first dose forward: to
 * tomorrow when today's time has passed, and to the next chosen weekday for a "some days" medication (up
 * to six days on). The series root sits on that rolled date, so a two-day window missed it.
 */
export const PRIMARY_RECOVERY_WINDOW_DAYS = 7;

/** The `GET /events` range of the lookup: the saved start through `PRIMARY_RECOVERY_WINDOW_DAYS` later. */
export function primaryRecoveryWindow(
  from: string,
  addDays: (ymd: string, days: number) => string,
): { start_date: string; end_date: string } {
  return { start_date: from, end_date: addDays(from, PRIMARY_RECOVERY_WINDOW_DAYS) };
}

/**
 * ONE lookup and ONE `medication_link_recovery` event per save attempt, however many extra dose times wait
 * on the answer (three extra times used to count three failed recoveries). `again()` opens the next attempt
 * (the partial-save warning's Retry).
 */
export function linkRecoveryAttempt(
  lookup: () => Promise<string | undefined>,
  report: (recovered: boolean) => void,
): { run: () => Promise<string | undefined>; again: () => void } {
  let tried = false;
  return {
    run: async () => {
      if (tried) return undefined;
      tried = true;
      const id = await lookup();
      report(!!id);
      return id;
    },
    again: () => {
      tried = false;
    },
  };
}

const clock = (time: string | null | undefined): string => {
  const m = /^(\d{1,2}):(\d{2})/.exec((time ?? '').trim());
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
};
const text = (s: string | null | undefined): string => (s ?? '').trim();

export function pickRecoveredPrimaryId(
  events: readonly CalendarEvent[] | null | undefined,
  fingerprint: PrimaryDoseFingerprint,
): string | null {
  if (!Array.isArray(events) || !fingerprint.name || !clock(fingerprint.scheduledTime)) return null;
  const ids = new Set<string>();
  for (const e of events) {
    if (e.event_type !== 'medication' || e.parent_event_id || e.is_virtual) continue;
    // A row that already points at another one is somebody's extra time, never a primary
    // (the list carries the link as `medication_group_id`, the detail as `refill_group_id`).
    if (e.refill_group_id) continue;
    if (e.medication_group_id && e.medication_group_id !== e.id) continue;
    if (text(e.medication_name || e.title) !== text(fingerprint.name)) continue;
    if (text(e.medication_dosage) !== text(fingerprint.dosage)) continue;
    if (clock(e.scheduled_time) !== clock(fingerprint.scheduledTime)) continue;
    const createdMs = e.created_at ? Date.parse(e.created_at) : NaN;
    if (!Number.isFinite(createdMs)) continue;
    if (createdMs < fingerprint.savedAfterMs - PRIMARY_RECOVERY_SKEW_MS) continue;
    ids.add(e.id);
  }
  return ids.size === 1 ? [...ids][0] : null;
}
