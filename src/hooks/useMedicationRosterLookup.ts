import type { CalendarEvent } from '@/api/calendarEvents';
import { useMedicationRoster } from '@/hooks/useCalendarEvents';

/**
 * THE COMPLETE POOL A CONFIRMATION NAMES DOSE TIMES FROM (owner decision
 * 2026-12-02): the Medications page's own roster read (`useMedicationRoster`:
 * every live medication plus the root of every discontinued or ended one), from
 * the same cache entry. A Delete / Discontinue / Reactivate dialog and the edit
 * form's linked note must never describe fewer times than the server acts on,
 * and a calendar window can simply be missing a linked time.
 *
 *   pending  the roster is on its way (first load, or a refetch after a write):
 *            the caller shows its loading state and keeps Confirm disabled, so
 *            no narrower sentence is ever shown first.
 *   roster   the rows, or `null` when they cannot be had (the read failed, or is
 *            paused offline with nothing cached): the caller then says "all of
 *            this medication's times".
 *
 * Mirrors mobile's `hooks/useMedicationRoster` (`useResolveMedicationRoster`).
 */
export interface MedicationRosterLookup {
  roster: readonly CalendarEvent[] | null;
  pending: boolean;
  /** Reads the roster again (the edit form's "Try again"); resolves with the rows, or `null` when still unreadable. */
  reload: () => Promise<readonly CalendarEvent[] | null>;
}

export function useMedicationRosterLookup(
  circleId: string,
  enabled: boolean = true
): MedicationRosterLookup {
  const query = useMedicationRoster(circleId, { enabled });
  const refetch = query.refetch;
  const reload = async (): Promise<readonly CalendarEvent[] | null> => {
    try {
      const result = await refetch({ cancelRefetch: false });
      return result.isError === true ? null : (result.data ?? null);
    } catch {
      return null;
    }
  };
  if (!enabled) return { roster: null, pending: false, reload };
  const failed = query.isError === true || query.fetchStatus === 'paused';
  if (failed) return { roster: null, pending: false, reload };
  if (query.data === undefined || query.isFetching === true) return { roster: null, pending: true, reload };
  return { roster: query.data, pending: false, reload };
}
