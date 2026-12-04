import { type ReactElement } from 'react';
import type { CalendarEvent } from '@/api/calendarEvents';
import { type MedicationLifecycleSurface } from '@/lib/analytics';
import { LinkedMedicationActionDialog } from './LinkedMedicationActionDialog';

// Discontinue / reactivate a medication (owner decision 2026-12-03: "the app asks, the customer decides").
// The dialog itself, the question ("All times / Only this time"), the per-row requests and the failure
// toast with Retry live in `LinkedMedicationActionDialog`; this wrapper only picks the direction.
//
// The times the confirmation names come off the COMPLETE roster (`useMedicationRosterLookup`), never `events`:
// opened from the calendar, a linked time outside the loaded window would be missing. While the roster loads
// the dialog shows a spinner with Confirm disabled; when it cannot be had it says so and never guesses.

export interface DiscontinueMedDialogProps {
  circleId: string;
  event: CalendarEvent;
  /**
   * Loaded events (calendar window or medication roster). ANALYTICS ONLY — they
   * bound `days_active` (earliest known scheduled date) and `had_confirmations`
   * (an honest lower bound). No request reads them, and neither does the copy: the times the
   * confirmation names come off the complete roster. Optional throughout.
   */
  events?: CalendarEvent[];
  /**
   * Explicit direction override (WA3). Pass the caller's aggregate/group
   * "inactive" flag when the tapped `event` is only a REPRESENTATIVE of a
   * whole-medication group (e.g. MedicationsPage's MedGroup) — the
   * representative's own `discontinued_at` can disagree with the group's
   * overall state in a mixed-state group (one series discontinued, a sibling
   * series of the same name+dose still active), which previously made the
   * dialog silently REACTIVATE when the user had clicked "Discontinue" on an
   * overall-active card. When omitted, direction derives from
   * `event.discontinued_at` as before — correct for single-event callers
   * (e.g. the Calendar detail flow) where there is no group to disagree with.
   */
  groupInactive?: boolean;
  /**
   * Which page raised this dialog. Analytics only — the breakdown key on
   * `medication_discontinued` / `medication_reactivated`, so the Calendar and
   * the Medications roster can be told apart from one shared component.
   */
  surface: MedicationLifecycleSurface;
  /**
   * Care recipient's IANA timezone. Analytics only — `days_active` counts whole
   * LOCAL days in that timezone (scheduled dates are naive local dates), so the
   * browser's timezone would give the wrong answer either side of midnight.
   * Optional because it is never load-bearing for the mutation; it falls back
   * to the project's documented default when a caller has not resolved it yet.
   */
  timezone?: string;
  onClose: () => void;
  /** Called after a successful status change (parent closes the detail modal). */
  onChanged?: () => void;
}

export function DiscontinueMedDialog({
  circleId,
  event,
  events,
  groupInactive,
  surface,
  timezone,
  onClose,
  onChanged,
}: DiscontinueMedDialogProps): ReactElement {
  const isDiscontinued = groupInactive ?? !!event.discontinued_at;
  return (
    <LinkedMedicationActionDialog
      circleId={circleId}
      event={event}
      // Requesting the OPPOSITE of the current state.
      action={isDiscontinued ? 'reactivate' : 'discontinue'}
      events={events}
      surface={surface}
      timezone={timezone}
      onClose={onClose}
      onChanged={onChanged}
    />
  );
}
