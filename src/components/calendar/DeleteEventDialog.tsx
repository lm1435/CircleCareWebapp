import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { getDeleteImpact, type CalendarEvent, type EventType } from '@/api/calendarEvents';
import { eventNoteCount } from './eventChipMeta';
import { useDeleteEvent } from '@/hooks/useCalendarEvents';
import { ConfirmDialog, RadioGroup, useToast } from '@/components/ui';
import { Analytics, type MedicationLifecycleSurface } from '@/lib/analytics';
import { useHourCycle } from '@/hooks/useHourCycle';
import { useMedicationRosterLookup } from '@/hooks/useMedicationRosterLookup';
import { useLinkedActionRunner } from '@/hooks/useLinkedActionRunner';
import { formatDoseClock } from '@/utils/medicationLinkCopy';
import { linkedActionFacts, planLinkedRequests } from '@/utils/linkedMedicationEdit';
import { getDateInTimezone } from '@/utils/timezone';
import { LinkedMedicationActionDialog } from './LinkedMedicationActionDialog';

/** Project-wide documented fallback when a circle has no timezone resolved. */
const DEFAULT_TIMEZONE = 'America/New_York';

// Task 1.5 — delete an event. MIRRORS mobile's scoped-delete semantics:
//   - Non-recurring → a simple confirm, DELETE with no scope params.
//   - Recurring → a 3-way choice (this event only / this & future / cancel) →
//     DELETE .../events/:eventId?deleteScope=single|future&scheduledDate=.
// The scoped DELETE always targets the PARENT series id (parent_event_id || id)
// and passes the INSTANCE's scheduled_date so the backend can split the series.
//
// M2: both paths now render through the SAME `ConfirmDialog` footer shape
// (one filled destructive button, one ghost cancel) instead of the recurring
// path hand-rolling its own `Modal` + footer. The scope picker is the
// `RadioGroup` `EditCirclePage` already uses — passed as the ReactNode
// `message` — with its OWN label (`deleteEvent.scopeLabel`, "What should be
// deleted?") rather than reusing the dialog title ("Delete medication" etc.) a second
// time as the group's accessible name: reusing it gave the dialog two
// headings that said the same thing.

export interface DeleteEventDialogProps {
  circleId: string;
  event: CalendarEvent;
  /**
   * Which page raised this dialog. Analytics only — the breakdown key on
   * `medication_deleted`. This dialog also deletes tasks/appointments, which
   * stay uninstrumented (a separate question), so the event is emitted only for
   * `event_type === 'medication'`.
   *
   * `null` for a surface that can only ever delete a non-medication (the Tasks
   * page). That is deliberately not a made-up member of
   * `MedicationLifecycleSurface` — the enum mirrors mobile's and must keep
   * meaning "a surface where medications live", so a value there would corrupt
   * the breakdown the moment someone did emit from it.
   */
  surface: MedicationLifecycleSurface | null;
  /**
   * Whether `event` IS the dose/occurrence the user picked (default `true`).
   *
   * The "This dose only / This and all future" picker anchors on
   * `event.scheduled_date`, which is only a real choice when the user tapped
   * that occurrence (the calendar). A Meds page CARD passes its group's
   * REPRESENTATIVE row — the series root, whose date is the START date the
   * caregiver never saw — so "future" deleted the whole medication and "single"
   * removed the recorded start-date dose (test-gap audit #1, proven live).
   *
   * `false` (a card) skips the picker and goes to the whole-medication dialog
   * (`LinkedMedicationActionDialog`, action `delete`): the app ASKS "All times /
   * Only this time" when other linked times have the same dose, then sends one
   * normal DELETE per chosen time with NO scope and NO date (owner decision
   * 2026-12-03). Mirrors mobile's `useMedicationActions` `doseScoped`.
   */
  doseScoped?: boolean;
  /**
   * Loaded events: analytics only. The dose times the whole-medication dialog
   * NAMES come off the COMPLETE roster (`useMedicationRosterLookup`).
   */
  events?: readonly CalendarEvent[];
  /** Care recipient's IANA timezone, for the same copy (which series are still running). */
  timezone?: string;
  onClose: () => void;
  /**
   * Called after a successful delete (parent typically closes the detail modal), with the scope that ran
   * (`all` when no picker was shown: the whole record went).
   */
  onDeleted?: (scope: DeleteScopeChoice | 'all') => void;
  /** Replaces the per-type "deleted" toast (the shift task editor says its own). */
  deletedMessage?: string;
}

type DeleteScopeChoice = 'single' | 'future';

/** The per-type half of the dialog's copy (see `copyByType` below). */
interface DeleteCopy {
  title: string;
  scopeSingle: string;
  scopeFuture: string;
  deleted: string;
}


/** How long the visit-notes count may take before the dialog goes on without it. */
const IMPACT_TIMEOUT_MS = 3000;

/**
 * 1.4.6 (owner 12-05): how many visit notes this appointment delete would remove, per choice. WARN ONLY.
 *  - one-off: the loaded `note_count` (no request).
 *  - repeating: GET /delete-impact for "this appointment only" and "this and all future" in parallel
 *    (3 s limit). A failed or slow request NEVER blocks the delete: `single` falls back to the loaded
 *    count, `future` is `null` (unknown) and the dialog says "Any visit notes are deleted too".
 * Appointments only: a task or a medication never asks.
 */
function useAppointmentNoteImpact(
  circleId: string,
  event: CalendarEvent,
  targetEventId: string,
  repeating: boolean,
  enabled: boolean
): { ready: boolean; single: number; future: number | null } {
  const loaded = eventNoteCount(event);
  const [state, setState] = useState<{ ready: boolean; single: number; future: number | null }>({
    ready: !enabled || !repeating,
    single: loaded,
    future: null,
  });
  useEffect(() => {
    if (!enabled || !repeating) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMPACT_TIMEOUT_MS);
    let live = true;
    const ask = (deleteScope: 'single' | 'future'): Promise<number | null> =>
      getDeleteImpact(
        circleId,
        targetEventId,
        { deleteScope, scheduledDate: event.scheduled_date },
        controller.signal
      ).catch(() => null);
    void Promise.all([ask('single'), ask('future')]).then(([single, future]) => {
      clearTimeout(timer);
      if (live) setState({ ready: true, single: single ?? loaded, future });
    });
    return () => {
      live = false;
      clearTimeout(timer);
      controller.abort();
    };
    // The answer is for THIS appointment and day; `loaded` is its fallback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [circleId, targetEventId, event.scheduled_date, repeating, enabled]);
  return state;
}

export function DeleteEventDialog({
  circleId,
  event,
  surface,
  events,
  doseScoped = true,
  timezone,
  onClose,
  onDeleted,
  deletedMessage,
}: DeleteEventDialogProps): ReactElement {
  const { t } = useTranslation(['calendar', 'common']);
  const { showToast } = useToast();
  const deleteEvent = useDeleteEvent(circleId);
  const hourCycle = useHourCycle();
  const { run } = useLinkedActionRunner(circleId);
  const isRecurring = !!event.recurrence_rule || !!event.parent_event_id;
  // The complete roster, read only where a medication's linked times matter: deleting the MAIN time (or "this
  // and all future" from its first day) would take every linked time with it. The whole-medication dialog
  // reads it itself. Never for a task or an appointment.
  const readsRoster = doseScoped && event.event_type === 'medication';
  const { roster, pending: rosterPending } = useMedicationRosterLookup(circleId, readsRoster);
  const [scope, setScope] = useState<DeleteScopeChoice>('single');
  const [running, setRunning] = useState(false);

  // Deletes target the parent series; pass the instance's scheduled_date.
  const targetEventId = event.parent_event_id || event.id;
  // Visit-notes warning (appointments only, doseScoped = the calendar/day dialog, never the Meds card path).
  const isAppointment = event.event_type === 'appointment';
  const impact = useAppointmentNoteImpact(circleId, event, targetEventId, isRecurring, isAppointment);
  const oneOffNotes = isAppointment && !isRecurring ? eventNoteCount(event) : 0;
  // Repeating: counts per choice; unknown `future` = the generic sentence, no counts.
  const impactUnknown = isAppointment && isRecurring && impact.ready && impact.future === null;
  const warnRepeating =
    isAppointment && isRecurring && impact.ready && (impactUnknown || impact.single > 0 || (impact.future ?? 0) > 0);
  const warnOneOff = oneOffNotes > 0;
  const warningShown = warnOneOff || warnRepeating;
  const warnedRef = useRef(false);
  warnedRef.current = warningShown;
  const title = event.medication_name || event.title;

  // Every item type names itself: a medication says "medication"/"dose", a
  // task "task", an appointment "appointment" — never the generic "event"
  // (matches mobile). Only the title, the two scope options and the success
  // toast are per-type; the messages, scope label, buttons and close label stay
  // shared in `deleteEvent.*`, whose own title/scope/toast are the fallback for
  // a missing or unknown `event_type`. LITERAL keys, not a built template, so
  // every one is resolved by the static translation-key scan.
  const copyByType: Record<EventType, DeleteCopy> = {
    medication: {
      title: t('deleteMedication.title'),
      scopeSingle: t('deleteMedication.scopeSingle'),
      scopeFuture: t('deleteMedication.scopeFuture'),
      deleted: t('deleteMedication.deleted'),
    },
    task: {
      title: t('deleteTask.title'),
      scopeSingle: t('deleteTask.scopeSingle'),
      scopeFuture: t('deleteTask.scopeFuture'),
      deleted: t('deleteTask.deleted'),
    },
    appointment: {
      title: t('deleteAppointment.title'),
      scopeSingle: t('deleteAppointment.scopeSingle'),
      scopeFuture: t('deleteAppointment.scopeFuture'),
      deleted: t('deleteAppointment.deleted'),
    },
    // Shifts are deleted from the Shifts view (`ShiftDetailModal`), which has
    // its own dialog; this entry only keeps the map total.
    shift: {
      title: t('deleteEvent.title'),
      scopeSingle: t('deleteEvent.scopeSingle'),
      scopeFuture: t('deleteEvent.scopeFuture'),
      deleted: t('deleteEvent.deleted'),
    },
  };
  const copy: DeleteCopy = copyByType[event.event_type] ?? {
    title: t('deleteEvent.title'),
    scopeSingle: t('deleteEvent.scopeSingle'),
    scopeFuture: t('deleteEvent.scopeFuture'),
    deleted: t('deleteEvent.deleted'),
  };

  /** Cancelling a dialog that showed the visit-notes warning is measured (a boolean, nothing else). */
  function cancelDialog(): void {
    if (warnedRef.current) Analytics.appointmentDeleteWarningCancelled({ repeating: isRecurring });
    onClose();
  }

  async function runDelete(options: Parameters<typeof deleteEvent.mutateAsync>[0]): Promise<void> {
    try {
      const result = await deleteEvent.mutateAsync(options);
      // CONFIRMED SUCCESS only, and MEDICATIONS only. No `deleteScope` means no
      // scope picker was shown (non-recurring), so the single record IS the
      // whole series. `capture` is non-throwing, so this cannot divert into the
      // catch below and report a successful delete as a failure.
      if (event.event_type === 'medication' && surface) {
        Analytics.medicationDeleted(circleId, {
          surface,
          scope: options.deleteScope ?? 'series',
          historyKept: result?.historyKept,
          keptPastDays: result?.keptPastDays,
          // The SERVER's count of dose-time series removed (absent on an older
          // backend and on a single-dose / "this and future" delete).
          seriesCount: result?.seriesCount,
        });
      }
      if (isAppointment) {
        // Enums, counts and booleans only. The count is the CHOSEN scope's (0 when unknown).
        const chosen: 'one_off' | 'single' | 'future' =
          options.deleteScope === 'single' || options.deleteScope === 'future' ? options.deleteScope : 'one_off';
        const noteCount =
          chosen === 'one_off' ? oneOffNotes : chosen === 'single' ? impact.single : impact.future ?? 0;
        Analytics.appointmentDeleted({
          scope: chosen,
          hadNotes: noteCount > 0,
          noteCount,
          warningShown,
        });
      }
      showToast(deletedMessage ?? copy.deleted, 'success');
      onDeleted?.(
        options.deleteScope === 'single' || options.deleteScope === 'future'
          ? options.deleteScope
          : 'all'
      );
      onClose();
    } catch {
      // useDeleteEvent surfaces its own permission/subscription/save toasts.
    }
  }

  if (!doseScoped) {
    // WHOLE-MEDICATION delete (a Meds page card): no picker, no date. A medication asks "All times / Only
    // this time" when other linked times have the same dose (`LinkedMedicationActionDialog`), and sends one
    // normal DELETE per chosen time. Never `event.scheduled_date` here: on a card that is a day nobody chose.
    if (event.event_type === 'medication') {
      return (
        <LinkedMedicationActionDialog
          circleId={circleId}
          event={event}
          action="delete"
          events={events}
          timezone={timezone}
          surface={surface}
          successMessage={deletedMessage}
          onClose={onClose}
          onChanged={() => onDeleted?.('all')}
        />
      );
    }
    return (
      <ConfirmDialog
        offlineKind="change"
        title={copy.title}
        message={<p className="m-0 text-base text-ink-2">{t('deleteMedication.wholeMessage', { title })}</p>}
        confirmLabel={t('deleteEvent.delete')}
        cancelLabel={t('common:cancel')}
        closeLabel={t('deleteEvent.close')}
        destructive
        loading={deleteEvent.isPending}
        loadingLabel={t('deleteEvent.deleting')}
        onConfirm={() => runDelete({ eventId: targetEventId })}
        onCancel={onClose}
      />
    );
  }

  // THE MAIN TIME CASCADES. Deleting the main row on the server removes EVERY linked time (any dose, any state),
  // and so does "this and all future" from its first day. When other linked times exist the app discontinues the
  // main time instead and says so (owner decision 2026-12-03). A "this dose only" never cascades.
  const linkedFacts =
    readsRoster && !rosterPending
      ? linkedActionFacts(roster, event, getDateInTimezone(timezone || DEFAULT_TIMEZONE))
      : null;
  const rootRow = roster?.find((e) => e.id === targetEventId);
  const wholeSeriesGoes = isRecurring
    ? scope === 'future' && !!rootRow && event.scheduled_date <= rootRow.scheduled_date
    : true;
  const mainKeptPlan =
    linkedFacts &&
    wholeSeriesGoes &&
    linkedFacts.groupId === linkedFacts.own.rootId &&
    linkedFacts.groupRootIds.length > 1
      ? planLinkedRequests('delete', linkedFacts, 'one')
      : null;
  const mainKeptLine = mainKeptPlan?.mainKept ? (
    <p className="m-0 text-base text-ink-2" data-testid="linked-main-kept">
      {t('linkedAction.mainKept', {
        time: mainKeptPlan.mainKept.time
          ? formatDoseClock(mainKeptPlan.mainKept.time, hourCycle)
          : mainKeptPlan.mainKept.name,
      })}
    </p>
  ) : null;

  async function keepMainInstead(plan: NonNullable<typeof mainKeptPlan>): Promise<void> {
    setRunning(true);
    try {
      await run(plan.requests, plan.requests.length, (pass) => {
        if (pass.succeeded > 0 && surface) {
          Analytics.medicationDeleted(circleId, { surface, scope: isRecurring ? 'future' : 'series' });
        }
        if (pass.allOk) showToast(t('discontinueMed.discontinuedToast'), 'success');
        if (pass.succeeded > 0 && !pass.isRetry) onDeleted?.(isRecurring ? 'future' : 'all');
      });
    } finally {
      setRunning(false);
    }
    onClose();
  }

  if (!isRecurring) {
    return (
      <ConfirmDialog
        offlineKind="change"
        title={copy.title}
        message={
          mainKeptLine || warnOneOff ? (
            <div className="flex flex-col gap-3">
              <p className="m-0 text-base text-ink-2">{t('deleteEvent.confirmMessage', { title })}</p>
              {warnOneOff && (
                <p className="m-0 text-base text-ink-2" data-testid="delete-notes-warning">
                  {t('deleteAppointment.notesWarning', { count: oneOffNotes })}
                </p>
              )}
              {mainKeptLine}
            </div>
          ) : (
            t('deleteEvent.confirmMessage', { title })
          )
        }
        confirmLabel={t('deleteEvent.delete')}
        cancelLabel={t('common:cancel')}
        closeLabel={t('deleteEvent.close')}
        destructive
        loading={deleteEvent.isPending || running}
        loadingLabel={t('deleteEvent.deleting')}
        confirmDisabled={readsRoster && rosterPending}
        // The PROMISE is returned, not discarded: `ConfirmDialog` holds its
        // double-submit guard for as long as it is pending, so a second press
        // is refused for the whole request rather than only for the tick.
        onConfirm={() => (mainKeptPlan ? keepMainInstead(mainKeptPlan) : runDelete({ eventId: event.id }))}
        onCancel={cancelDialog}
      />
    );
  }

  // Recurring: the same ConfirmDialog shape, with the intro sentence + scope
  // RadioGroup passed as the (ReactNode) message. A ReactNode message renders
  // full-width/left-aligned rather than the centered short-copy treatment, so
  // the picker isn't squeezed.
  return (
    <ConfirmDialog
      offlineKind="change"
      title={copy.title}
      message={
        <div className="flex flex-col gap-4">
          <p className="m-0 text-base text-ink-2">{t('deleteEvent.recurringMessage', { title })}</p>
          <RadioGroup
            label={t('deleteEvent.scopeLabel')}
            value={scope}
            onChange={(value) => setScope(value as DeleteScopeChoice)}
            options={[
              { value: 'single', label: copy.scopeSingle },
              { value: 'future', label: copy.scopeFuture },
            ]}
          />
          {warnRepeating && (
            <div className="flex flex-col gap-2" data-testid="delete-notes-warning">
              <p className="m-0 text-base text-ink-2">
                {impactUnknown ? t('deleteAppointment.notesUnknown') : t('deleteAppointment.notesRepeating')}
              </p>
              {!impactUnknown && (
                <dl className="m-0 flex flex-col gap-1 text-sm text-ink-3">
                  {impact.single > 0 && (
                    <div className="flex justify-between gap-3" data-testid="delete-notes-count-single">
                      <dt>{copy.scopeSingle}</dt>
                      <dd className="m-0 font-medium text-ink">{t('notes.noteCount', { count: impact.single })}</dd>
                    </div>
                  )}
                  {(impact.future ?? 0) > 0 && (
                    <div className="flex justify-between gap-3" data-testid="delete-notes-count-future">
                      <dt>{copy.scopeFuture}</dt>
                      <dd className="m-0 font-medium text-ink">{t('notes.noteCount', { count: impact.future ?? 0 })}</dd>
                    </div>
                  )}
                </dl>
              )}
            </div>
          )}
          {mainKeptLine}
        </div>
      }
      confirmLabel={t('deleteEvent.delete')}
      cancelLabel={t('common:cancel')}
      closeLabel={t('deleteEvent.close')}
      destructive
      loading={deleteEvent.isPending || running}
      loadingLabel={t('deleteEvent.deleting')}
      confirmDisabled={(readsRoster && rosterPending) || (isAppointment && !impact.ready)}
      // Returned, not discarded — see the non-recurring branch above. This is
      // the path that matters most: delete-one-occurrence is one of the three
      // backend routes that insert against the partial unique index with no
      // 23505 recovery, so a second DELETE that races the first is answered
      // with a 500 over a delete that already worked.
      onConfirm={() =>
        mainKeptPlan
          ? keepMainInstead(mainKeptPlan)
          : runDelete({
              eventId: targetEventId,
              deleteScope: scope,
              scheduledDate: event.scheduled_date,
            })
      }
      onCancel={cancelDialog}
    />
  );
}
