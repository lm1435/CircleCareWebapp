import { useEffect, useRef } from 'react';
import { addDays } from '@/components/calendar/dateMath';
import { getEventsPresence } from '@/api/calendarEvents';
import { Analytics } from '@/lib/analytics';
import { getCircles } from '@/api/circles';
import {
  clearFirstRunRequired,
  createdOnOrAfterRequiredSince,
  markFirstRunRequired,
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
  /** `circle.created_at`: the server-derived path only applies to circles made on/after FIRST_ITEM_REQUIRED_SINCE. */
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
  const { circleId, circleCreatedAt, circleLoaded, isOwner, canEdit, viewOnly, timezone, suppressed, onResume } = input;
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
    const hasMarker = readFirstRunRequired() === circleId;
    // SERVER-DERIVED path (another device, the app, a cleared browser): no local marker, but a circle made on/after the cutoff.
    if (!hasMarker && !createdOnOrAfterRequiredSince(circleCreatedAt)) return;

    const today = getDateInTimezone(timezone);
    void (async () => {
      try {
        if (!hasMarker) {
          // Only the circle this user owns (a second circle by an existing owner stays optional). Unknown = no force.
          const circles = await getCircles();
          const owned = circles.filter((c) => (c as { role?: string }).role === 'owner');
          if (!aliveRef.current || owned.length !== 1 || owned[0]?.id !== circleId) return;
        }
        const presence = await getEventsPresence(circleId, {
          start_date: addDays(today, -30),
          end_date: addDays(today, 180),
        });
        if (!aliveRef.current || !isCompletePresence(presence)) return;
        if (firstItemKind(presence) !== null) {
          // Added elsewhere (or the marker outlived its purpose): nothing is owed.
          if (hasMarker) clearFirstRunRequired();
          return;
        }
        // Without a marker the derived condition forced it: write it, so clear-on-save behaves the same.
        if (!hasMarker) markFirstRunRequired(circleId);
        Analytics.firstRunResumed(circleId, hasMarker ? 'reload' : 'other_device');
        onResumeRef.current();
      } catch {
        // Unknown never forces, and is not retried.
      }
    })();
  }, [circleId, circleCreatedAt, circleLoaded, isOwner, canEdit, viewOnly, timezone, suppressed]);
}
