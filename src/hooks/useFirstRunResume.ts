import { useEffect, useRef } from 'react';
import { addDays } from '@/components/calendar/dateMath';
import { getEventsPresence } from '@/api/calendarEvents';
import { Analytics } from '@/lib/analytics';
import {
  clearFirstRunRequired,
  readFirstRunRequired,
} from '@/lib/firstRunRequired';
import { firstItemKind } from '@/lib/todayCoaching';
import { getDateInTimezone } from '@/utils/timezone';

/**
 * RESUME A REQUIRED FIRST RUN AFTER A RELOAD (owner 2026-11-28, "force first item"). Mounted on Today.
 * Mirror of mobile's hooks/useFirstRunResume. Calls `onResume` (which opens the wizard on its item-choice
 * step) ONLY when ALL of these hold, and otherwise does nothing:
 *   - the persisted marker (lib/firstRunRequired) names THIS circle for THIS user (it exists only for a
 *     circle the first run itself created, so never for an old empty circle, a helper, a recipient, a
 *     manager or a later second circle);
 *   - the viewer OWNS the circle and can write to it (a view-only / read-only circle is never forced);
 *   - a FRESH server read (not the react-query cache: an item added on another device must be seen)
 *     SUCCEEDED and says the circle has no medication, appointment or task.
 * A failed or malformed read does not force and is not retried (no loop; offline is not a lock-in); the
 * marker stays for the next load. A read that finds an item clears the stale marker. One attempt per circle.
 */
export interface FirstRunResumeInput {
  circleId: string;
  /** `circle.created_at`: unused since 1.4.6 (the server-derived path is retired); kept so callers compile. */
  circleCreatedAt?: string | null;
  /** The circle has loaded and is this one. */
  circleLoaded: boolean;
  isOwner: boolean;
  canEdit: boolean;
  viewOnly: boolean;
  /** The recipient's zone (the presence window is built on its "today"); null while unknown. */
  timezone: string | null;
  /** A first-run wizard is already on screen. */
  suppressed: boolean;
  onResume: () => void;
}

function isCompletePresence(value: unknown): boolean {
  const v = value as { medication?: unknown; appointment?: unknown; task?: unknown } | null | undefined;
  return (
    !!v &&
    typeof v.medication === 'boolean' &&
    typeof v.appointment === 'boolean' &&
    typeof v.task === 'boolean'
  );
}

export function useFirstRunResume(input: FirstRunResumeInput): void {
  const { circleId, circleLoaded, isOwner, canEdit, viewOnly, timezone, suppressed, onResume } = input;
  const attemptedForRef = useRef<string | null>(null);
  const aliveRef = useRef(true);
  const onResumeRef = useRef(onResume);
  onResumeRef.current = onResume;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!circleId || suppressed || !circleLoaded || !timezone) return;
    if (!isOwner || !canEdit || viewOnly) return;
    if (attemptedForRef.current === circleId) return;
    attemptedForRef.current = circleId;
    // 1.4.6: Skip is allowed and nothing is forced on a new circle. The SERVER-DERIVED path (no marker, a circle
    // made after the cutoff) is retired; only a marker left by a 1.4.5 first run in this browser still resumes.
    const hasMarker = readFirstRunRequired() === circleId;
    if (!hasMarker) return;

    const today = getDateInTimezone(timezone);
    void (async () => {
      try {
        const presence = await getEventsPresence(circleId, {
          start_date: addDays(today, -30),
          end_date: addDays(today, 180),
        });
        if (!aliveRef.current || !isCompletePresence(presence)) return;
        if (firstItemKind(presence) !== null) {
          // Added elsewhere (or the marker outlived its purpose): nothing is owed.
          clearFirstRunRequired();
          return;
        }
        Analytics.firstRunResumed(circleId, 'reload');
        onResumeRef.current();
      } catch {
        // Unknown never forces, and is not retried.
      }
    })();
  }, [circleId, circleLoaded, isOwner, canEdit, viewOnly, timezone, suppressed]);
}
