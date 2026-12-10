import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { DrugSearchResult } from '@/api/drugs';
import { DrugAutocomplete } from './DrugAutocomplete';
import { DoctorField } from './DoctorField';
import { NotificationInfoModal } from './NotificationInfoModal';
import { RemindersAppBox } from '@/components/appFirst/RemindersAppBox';
import { DoseQuietHoursNote } from './DoseQuietHoursNote';
import { DosePastTimeNote } from './DosePastTimeNote';
import { DoseDuplicateNote, DoseSummaryLine } from './DoseSummaryLine';
import { MedicationPhotoField, MedicationRefillFields } from './MedicationMoreDetails';
import {
  deleteMedicationPhoto,
  getMedicationFormDetails,
  uploadMedicationPhoto,
} from '@/api/medicationPhoto';
import {
  EMPTY_MEDICATION_DETAILS,
  daysSupplyRate,
  derivedPillsPerDay,
  isCountableForm,
  medicationDetailsFromEvent,
  medicationDetailsPayload,
  pillsPerDayForStorage,
  type MedicationDetailsHydration,
  type MedicationDetailsState,
} from '@/utils/medicationDetailsForm';
import { siblingDosePayload } from '@/utils/firstRunMedication';
import { pickRecoveredPrimaryId, primaryRecoveryWindow } from '@/utils/recoverPrimaryDoseId';
import { LinkedTimeline } from '@/components/calendar/LinkedTimeline';
import { linkedEditCouldShare, linkedEditQuestion, linkedNewOwnTime, linkedOnlyLine, linkedSheetTitle, linkedTimeline, sharedDetailChanges, LINKED_REMINDER_FIELDS, type LinkedEditQuestion } from '@/utils/linkedMedicationEdit';
import { firstDayRow, linkedChangeRows, longDate, openedOnlyRows, repeatLabel, type ChangeRowContext, type OpenedStored, type TimeDetails } from '@/utils/linkedChangeRows';
import { LinkedChangeList, type NewTimeLine } from './LinkedChangeList';
import { runEditSave, type EditSaveStepId } from '@/utils/medicationEditSave';
import {
  firstDayGroups,
  scheduleChangeOf,
  pastOneOffRepeatDaysSince,
  endTodayFor,
  daysSinceBucket,
  scheduleChangedEvent,
  scheduleFailureOf,
  scheduleRequestBody,
  startDayLocked,
  withoutScheduleFields,
  type FirstDayGroup,
} from '@/utils/medicationScheduleChange';
import {
  NO_PENDING_TIMES,
  addTime,
  clockInUse,
  editTimesFacts,
  hasPendingTimes,
  newTimePayload,
  newTimeStartDate,
  liveTimeInLink,
  planTimes,
  reactivatedEndDate,
  timesAfter,
  type EditTimesFacts,
  type PendingTimes,
  type TimesPlan,
  scheduleAnchorFor,
} from '@/utils/medicationEditTimes';
import { EditSummaryRow } from './EditSummaryRow';
import { MedicationTimesEditor } from './MedicationTimesEditor';
import { formatDoseClock, noBreakTime } from '@/utils/medicationLinkCopy';
import { useMedicationRosterLookup } from '@/hooks/useMedicationRosterLookup';
import { clearOnEdit, editPatch } from '@/utils/editPatch';
import { recurrenceForSave } from '@/utils/recurrenceForSave';
import {
  getEvents as getEventsRequest,
  deleteEvent as deleteEventRequest,
  updateEvent as updateEventRequest,
  setMedicationStatus,
  changeMedicationSchedule,
  eventFormSchema,
  SERIES_ROOT_CONTENT_FIELDS,
  type CalendarEvent,
  type CreateEventRequest,
  type EventsPresence,
  type EventType,
  type SeriesRoot,
} from '@/api/calendarEvents';
import { useCachedCircleEvents, useCreateEvent, useUpdateEvent } from '@/hooks/useCalendarEvents';
import { useAddShiftTask } from '@/hooks/useShiftTasks';
import { useHandleShiftFailure } from '@/hooks/useShifts';
import type { CreateShiftTaskBody } from '@/api/shiftTasks';
import {
  isShiftEndedError,
  isShiftInvalidDateError,
  isShiftNotFoundError,
} from '@/api/shifts';
import { isShiftTaskOutsideError, isShiftTaskTimeUnsupportedError } from '@/api/shiftTasks';
import { classifyShiftFailure } from '@/lib/shiftErrors';
import { ShiftInlineError } from '@/components/shifts/ShiftInlineError';
import {
  crossesMidnightSide,
  shiftContextFromLink,
  windowDayForTime,
  type ShiftWindowContext,
  outsideShiftClocks,
  spanInsideShiftWindow,
  timeInsideShiftWindow,
  type ShiftTaskContext,
} from '@/components/shifts/shiftTasks';
import { shiftEnd } from '@/components/shifts/shiftUtils';
import { DeleteEventDialog } from './DeleteEventDialog';
import { writeFirstMedNote } from '@/lib/firstMedNote';
import { createSaveIntentKeys } from '@/lib/saveIntentKeys';
import { markItEligible, toWireTime, type SavedMedicationInfo } from '@/utils/firstMedSaved';
import { useProviders } from '@/hooks/useProviders';
import type { Provider } from '@/api/providers';
import { WEB_ENTRY_SOURCE } from '@/utils/entrySource';
import { useCircle } from '@/hooks/useCircle';
import { apiErrorStatus, classifyFailureCode, isNonRetryableRefusal, isPermissionDeniedError, isSubscriptionRequiredError } from '@/lib/apiErrors';
import { invalidateCircleAccessFlags } from '@/lib/circleAccessFlags';
import { usePremiumGate } from '@/hooks/usePremiumGate';
import { useSessionDraft } from '@/hooks/useSessionDraft';
import { useDiscardChangesGuard } from '@/hooks/useDiscardChangesGuard';
import { useGuardedSubmit } from '@/hooks/useGuardedSubmit';
import { queryClient } from '@/lib/queryClient';
import { queryKeys } from '@/lib/queryKeys';
import {
  Analytics,
  type AppointmentAbandonField,
  type DoseDuplicateSource,
  type EntryFormOrigin,
  type EntryFormStep,
  type TimeChipId,
} from '@/lib/analytics';
import { firstRunFailReason, firstRunFunnel } from '@/lib/firstRunFunnel';
import { chipForTime } from '@/lib/medTimeOfDay';
import { useAuthStore } from '@/store/authStore';
import { useLargeTextLayoutEvent } from '@/lib/largeText';
import { TimeChips } from './TimeChips';
import { tipTargetProps } from '@/tips/targets';
import { tipContext, useTipGuide } from '@/tips/TipsProvider';
import { TipsReplayButton } from '@/tips/TipsReplayButton';
import type { GuideId } from '@/tips/guides';
import { PickerTile } from '@/components/ui/PickerTile';
import { VALUE_TILE_LABEL } from '@/components/ui/ChoiceTileButton';
import { MoreDetailsCard } from './MoreDetailsCard';
import { RemindersSummaryRow } from './RemindersSummaryRow';
import { prefersReducedMotion } from '@/components/ui/motion';
import { reminderSummary } from '@/lib/reminderSummary';
import { APPOINTMENT_TITLE_KEYS, TASK_TITLE_KEYS } from '@/lib/quickPicks';
import { deriveTitleSuggestions } from '@/lib/titleSuggestions';
import {
  DEFAULT_DURATION_MINUTES,
  assignedToForSave,
  defaultReminder15mFor,
  hydratedReminder15m,
  reminderFlagsForSave,
  remindersApply,
  shiftEndTimeStr,
  presetEndTimeStr,
  spanMinutes,
} from '@/lib/eventForm';
import {
  CHIP_UNSELECTED,
  CHOICE_TILE_BOX,
  CHOICE_TILE_LABEL,
  INPUT_ERROR,
  VALUE_TILE_CLEARABLE_BODY,
  VALUE_TILE_CLEARABLE_BOX,
  VALUE_TILE_CLEAR_BUTTON,
  choiceTileClass,
  choiceTileSubClass,
} from '@/components/ui/inputStyles';
import {
  Button,
  Card,
  Checkbox,
  ChipSelect,
  ChoiceTileButton,
  ConfirmDialog,
  Eyebrow,
  Icon,
  Modal,
  RequiredMarker,
  SegmentedControl,
  Spinner,
  Text,
  TextArea,
  TextField,
  Toggle,
  useToast,
  validateWithZod,
  focusFirstError,
  type FieldErrors,
} from '@/components/ui';
import {
  getDateInTimezone,
  getDeviceTimezone,
  getTimezoneLabel,
  isEventPastDue,
  timezonesAreDifferent,
} from '@/utils/timezone';
import {
  defaultNewEventDate,
  eventDatesForApi,
  eventDatesFromApi,
  extraDoseForApi,
  viewerInstant,
} from '@/utils/recipientEventDate';
import { useHourCycle } from '@/hooks/useHourCycle';
import { useSeriesRoot } from '@/hooks/useSeriesRoot';
import { EVENT_FIELD_LIMITS, MEDICATION_FIELD_LIMITS } from '@/constants/eventFieldLimits';
import { DaysOfWeekPicker } from './DaysOfWeekPicker';
import {
  clockRangeText as clockRangeTextFor,
  clockText as clockTextFor,
  viewerRangeForCaption,
} from './zoneCaptionRange';
import {
  addDays,
  daysBetween,
  formatDateForDisplay,
  getDayOfWeek,
  getWeekdayName,
  nextDateOnWeekdays,
} from './dateMath';
import { formatRecurrenceLabel, formatWeekdayList } from './recurrenceLabel';

// Task 1.4 — create/edit form modal for all three event types.
//
// MIRRORS mobile/src/screens/calendar/AddEventScreen.tsx:
//   - three event_types with a type selector (locked in edit mode, like mobile)
//   - title (medication uses medication_name), date, optional time (→ all-day),
//     end time / duration for appt/task, location, notes, recurrence picker
//     (daily | every_other_day | weekly | monthly | yearly | cycle:N:M) +
//     recurrence end date, assignee picker (task/appt), medication dosage,
//     reminder toggles.
//
// TIMEZONE (CRITICAL) — mobile is canonical; see utils/recipientEventDate.
//
// The caregiver types in THEIR OWN timezone. The form's date/time fields are
// the VIEWER's wall clock; `scheduled_date` / `scheduled_time` are stored as
// naive values in the CARE RECIPIENT's frame. So the save CONVERTS
// (viewer -> recipient) and hydration converts BACK (recipient -> viewer).
//
//   Caregiver in Denver (MT), recipient in Chicago (CT):
//   types 8:00 PM -> stores 21:00 CT.
//
// Both directions go through ONE module, `eventDatesForApi` /
// `eventDatesFromApi`, because they must be exact inverses and the only way to
// keep two functions inverse is to make them impossible to change separately.
// Mobile shipped the save conversion WITHOUT the hydration conversion, so an
// 8 PM dose reopened as 2 AM the next day and saving it untouched moved the
// real dose. `save(hydrate(stored)) === stored` is the property that matters.
//
// Nothing is hidden from the user: whenever the zones differ the time field
// shows the conversion live ("8:00 PM Denver = 9:00 PM Chicago"). Asking a caregiver to
// convert in their head is where the errors come from.
//
// NEVER new Date(`${d}T${t}`)/.getHours()/.split('T')[0] on these values.

/** The three types this form creates and edits. Shifts have their own form. */
export type FormKind = 'medication' | 'appointment' | 'task';

export interface AddEventModalProps {
  circleId: string;
  /** Existing event when editing; omit/undefined for create. */
  event?: CalendarEvent | null;
  /**
   * The type to create. Required in create mode: there is no type switcher (one form per type);
   * ignored when editing (the event's own type decides).
   */
  initialType?: FormKind;
  /**
   * Preselect a doctor on a NEW appointment (the doctor's Visits & notes page
   * "Add an appointment"). The doctor's address fills an empty location, as when
   * it is picked. Ignored when editing (the stored link is the value).
   */
  initialProviderId?: string;
  onClose: () => void;
  /**
   * Called after a successful create/update (parent typically closes + toasts). A NEW
   * medication passes what it saved (onboarding 1.3.1: the first-run payoff and Today's
   * Mark it note are built from it); every other save passes nothing.
   */
  onSaved?: (saved?: SavedMedicationInfo) => void;
  /**
   * FIRST-RUN MODE (onboarding 1.3.1): the setup wizard's "Add {{name}}'s first med" opens
   * THIS form (the real one, not a copy) headed by "{{NAME}}'S FIRST MED" / "What does
   * {{name}} take?" with the hint, "Skip for now" in place of Cancel. Only meaningful on a
   * NEW simple medication; ignored everywhere else. `onClose` without a save = skipped.
   */
  firstRun?: boolean;
  /**
   * How the form was opened, for the form-funnel analytics (`entry_form_opened`
   * and the abandon events). Defaults to 'other'.
   */
  entry?: EntryFormOrigin;
  /**
   * FIRST RUN v2 (1.4.3): show the type switch (Medication · Appointment · Task) above the form,
   * opening on `initialType` (Medication). The WEB FORM HAS NO TYPE SWITCH of its own (one form per
   * type; the global Create menu picks the type first), so this is the shared `SegmentedControl`,
   * the same component the mobile form's switcher is. Each tab is the real form for that type.
   * Create only; ignored when editing.
   */
  firstRunTypeSwitch?: boolean;
  /**
   * REQUIRED first run (owner 2026-11-28, "force first item"): there is no "Skip for now" - the footer
   * button is "Back", and every way out without a save (Back, the x, Escape) is the host's cue to return
   * to the item-choice step instead of ending the run. Only meaningful with `firstRun`.
   */
  firstRunRequired?: boolean;
  /** Required run: a confirmed "Discard changes?" starts the form over (the host remounts it on the default tab). */
  onFirstRunRequiredReset?: () => void;
  /** Required run: the quiet "Sign out" link shown top-right in the header row. */
  firstRunHeaderAction?: ReactNode;
  /** First run v2: what was saved, for the All set screen. Any of the three types. */
  onFirstRunItemSaved?: (item: FirstRunSavedItem) => void;
  /**
   * SHIFT MODE (1.4.3): the TASK form for a task that rides a care shift. Add: the task is created on this shift
   * in ONE write (POST .../shift/tasks carrying every field). Edit: opened from the shift list. The date is locked to
   * the shift day, the time is required and inside the window, the repeat is the shift's, and "Who does it" is
   * the shift's coverer (never an assignee). An edit of a linked task from the Tasks / Calendar pages derives the
   * same context from the task's own `shift` link when this is omitted.
   */
  shiftContext?: ShiftTaskContext | null;
  /** Where a linked task edited outside the shift came from (analytics `shift_task_edit_opened.source`). */
  shiftEditSource?: 'tasks' | 'calendar';
  /**
   * Shift mode: called after a save INSTEAD of `onClose`, with the task's id (the new task for an add), so
   * the shift detail can ring the row. Omitted = `onClose`.
   */
  onShiftTaskSaved?: (result: { mode: 'add' | 'edit'; taskId: string }) => void;
  /**
   * WINDOW MODE (1.4.3, "Add to this shift"): the medication or appointment form opened from a shift. The day is
   * locked to the shift day, the (first dose's / start) time defaults inside the window and must stay inside it
   * (an after-midnight time of an overnight shift is the NEXT day), and an appointment's "Who's going" opens on the
   * shift's coverer. The item is an ordinary event created through the normal path: NOT linked to the shift.
   * Create only; ignored for a task (that is `shiftContext`) and when editing.
   */
  shiftWindow?: ShiftWindowContext | null;
  /**
   * Window mode: called after a save INSTEAD of `onClose`, with the new item's id, so the shift detail can ring its
   * row. Omitted = `onClose`.
   */
  onShiftItemSaved?: (result: { type: 'medication' | 'appointment'; id: string }) => void;
  /** The Delete button's confirmed delete went through (the editor then closes). */
  onDeleted?: () => void;
}

/** What a first-run save made (first run v2, All set). Never sent to analytics. */
export interface FirstRunSavedItem {
  type: FormKind;
  title: string;
  /** The recipient's wall clock `HH:MM`, or null ("Any time"). */
  recipientTime: string | null;
  scheduledDate: string | null;
  timezone: string;
  /** The medication's details (dose, repeat, start), when the type is medication. */
  medication?: SavedMedicationInfo;
}

type RecurrenceChoice =
  | 'none'
  | 'daily'
  | 'every_other_day'
  | 'weekly'
  | 'monthly'
  | 'yearly'
  | 'cycle'
  // Not a stored rule: `weekly` + `recurrence_days`. LAST, after Cycle — the
  // same position as mobile's Repeat sheet tile.
  | 'days_of_week'
  // Not a stored rule either: the form's name for `as_needed: true` (a
  // medication with NO schedule). Offered on a NEW medication only, and locked
  // once saved (the server answers AS_NEEDED_IMMUTABLE to a flip either way).
  | 'as_needed';

const RECURRENCE_CHOICES: RecurrenceChoice[] = [
  'none',
  'daily',
  'every_other_day',
  'weekly',
  'monthly',
  'yearly',
  'cycle',
  'days_of_week',
  'as_needed',
];

/**
 * A stored `recurrence_days` as a clean set: integers 0..6 (0=Sun — never 7),
 * deduped, ascending. Anything else in the column is dropped, not guessed at.
 */
function cleanRecurrenceDays(days: readonly number[] | null | undefined): number[] {
  if (!days) return [];
  return [...new Set(days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort(
    (a, b) => a - b
  );
}

/**
 * Map a stored recurrence_rule (+ days) back to the form's choice, cycle parts
 * and day set. `weekly` with a non-empty day set IS "Days of the week" — a
 * single day included ("Weekly on Mon" reopens on the days picker, as on mobile).
 */
function parseRecurrence(
  rule: string | null | undefined,
  recurrenceDays?: readonly number[] | null
): {
  choice: RecurrenceChoice;
  daysOn: string;
  daysOff: string;
  days: number[];
} {
  if (!rule) return { choice: 'none', daysOn: '7', daysOff: '7', days: [] };
  if (rule.startsWith('cycle:')) {
    const [, on, off] = rule.split(':');
    return { choice: 'cycle', daysOn: on || '7', daysOff: off || '7', days: [] };
  }
  if (rule === 'weekly') {
    const days = cleanRecurrenceDays(recurrenceDays);
    if (days.length > 0) return { choice: 'days_of_week', daysOn: '7', daysOff: '7', days };
  }
  if (rule !== 'days_of_week' && rule !== 'as_needed' && (RECURRENCE_CHOICES as string[]).includes(rule)) {
    return { choice: rule as RecurrenceChoice, daysOn: '7', daysOff: '7', days: [] };
  }
  return { choice: 'none', daysOn: '7', daysOff: '7', days: [] };
}

// Static ids — one AddEventModal is mounted at a time, and the earlier-reminders
// group needs stable targets for aria-labelledby / aria-describedby.
/** The Reminders fieldset the summary row scrolls to (stable for tests and the e2e spec). */
const REMINDERS_FIELDSET_ID = 'reminders-fieldset';
/** The simple forms' Reminders accordion panel (the summary row's aria-controls target). */
const REMINDERS_PANEL_ID = 'reminders-summary-panel';
const EARLIER_REMINDERS_LABEL_ID = 'reminders-earlier-label';
const EARLIER_REMINDERS_WARNING_ID = 'reminders-earlier-warning';
const FOLLOW_UP_ONLY_TITLE_ID = 'reminders-follow-up-only-title';
// The days-of-week picker: its group id doubles as the field-error focus target.
const RECURRENCE_DAYS_ID = 'recurrence_days';

const RECURRENCE_DAYS_ERROR_ID = 'recurrence_days-error';
/** Where focus goes first after a refused save: the form's fields in reading order. */
const FOCUS_ORDER = [
  'medication_name',
  'title',
  'medication_dosage',
  'time-chips-morning',
  'scheduled_date',
  'scheduled_time',
  'endTime',
  'location',
  'description',
  'assigned_to',
  'recurrence_rule',
  'as_needed_reason',
  'alert_days_before',
  RECURRENCE_DAYS_ID,
  'recurrence_end_date',
];
/**
 * The simple forms' fields drawn as PickerTiles (owner 2026-11-10): the hidden input keeps the field id, the
 * tile button is `${id}-tile` and is what an error focuses (the input is out of the tab order).
 */
const PICKER_TILE_FIELDS = new Set(['scheduled_date', 'recurrence_end_date', 'scheduled_time', 'endTime']);
const SIMPLE_FOCUS_ORDER = FOCUS_ORDER.flatMap((id) => (PICKER_TILE_FIELDS.has(id) ? [`${id}-tile`, id] : [id]));
/** A refused simple save's errors, keyed where focus should land: the first chip, a tile. */
function simpleFocusErrors(
  errors: FieldErrors,
  kind: 'medication' | 'appointment' | 'task'
): FieldErrors {
  const mapped: FieldErrors = { ...errors };
  // An unset medication time points at the first chip ("Other…" is the custom-time picker).
  if (kind === 'medication' && errors.scheduled_time) mapped['time-chips-morning'] = errors.scheduled_time;
  for (const id of PICKER_TILE_FIELDS) if (errors[id]) mapped[`${id}-tile`] = errors[id];
  return mapped;
}
const RECURRENCE_DAYS_LOCK_ID = 'recurrence_days-lock';
const RECURRENCE_DAYS_NOTE_ID = 'recurrence_days-tznote';

/**
 * A NEW medication dose on circle pair (`scheduledDate`, `scheduledTime`) starts with the next dose (the backend
 * rolls it, `medicationStartRoll.ts`): its day is TODAY on the circle's calendar and its time already passed on the
 * circle's clock. Both are read in the circle (recipient) zone, never the viewer's device zone.
 */
function circleDosePassedToday(
  scheduledDate: string,
  scheduledTime: string | null | undefined,
  timezone: string
): boolean {
  return (
    !!scheduledTime &&
    scheduledDate === getDateInTimezone(timezone) &&
    isEventPastDue(scheduledDate, scheduledTime, timezone)
  );
}

/**
 * The viewer's end time for a stored `duration_minutes`, ROLLING OVER midnight.
 *
 * Deliberately NOT `addMinutesToTimeStr`, which clamps at 23:59. That clamp is
 * wrong here, because this is reconstructing a duration that was already stored
 * (the duration chips / default end do not clamp either: `presetEndTimeStr`).
 *
 * With the clamp, a 22:00 appointment of 180 minutes hydrates as 23:59, passes
 * the `end > start` check, and an untouched Save writes `duration_minutes: 119`
 * — a three-hour appointment silently becomes 1h59m. Rolling over yields 01:00,
 * which fails validation and tells the user, which is the correct failure while
 * this form has a single date field and cannot express a midnight crossing.
 *
 * See the note in the audit: making such events actually editable is a product
 * change (a second date, or an explicit "ends next day"), not a formatting one.
 */
function endTimeForDuration(startStr: string, durationMinutes: number): string {
  const [hh, mm] = startStr.split(':').map(Number);
  const total = (hh * 60 + mm + durationMinutes) % 1440;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** The reminder controls as one value, for the sync rules below. */
export interface ReminderControlState {
  notificationsEnabled: boolean;
  /** The anchor alert AT the scheduled time — opt-OUT, on by default. */
  reminderAtDue: boolean;
  reminder24h: boolean;
  reminder1h: boolean;
  reminder30m: boolean;
  reminder15m: boolean;
}

export type ReminderControlField = keyof ReminderControlState;

function noEarlierRemindersIn(state: ReminderControlState): boolean {
  return !state.reminder24h && !state.reminder1h && !state.reminder30m && !state.reminder15m;
}

/**
 * Next reminder-control state for one user toggle — pure, so the coupling rules
 * are testable without the modal.
 *
 * MEDICATION IS NEVER COUPLED. `notifications_enabled` alone produces the push
 * at the dose time plus the whole escalation chain, so the master toggle is
 * already honest on its own and the four `reminder_*` flags are genuinely
 * optional extras. Linking them would either invent a pre-reminder the user did
 * not ask for or switch off the missed-dose alerts.
 *
 * For task / appointment the four flags used to be the ONLY notifications, so
 * "master on + all four off" read as "on" and notified nobody. `reminderAtDue`
 * changes that: with it on, the entry still alerts at the scheduled time. What
 * is left is ONE-WAY — the boxes can take the master down, the master never
 * touches a box:
 *
 *  1. GONE. Master off → on used to re-check `reminder15m` whenever nothing
 *     would fire (all four earlier boxes off AND the anchor off), so that the
 *     toggle never read "on" over an entry that could not speak. It was the last
 *     path that could tick a box the user had not tapped, and NO path may do
 *     that any more: "Earlier reminders" is opt-in end to end, from the
 *     fresh-form default (`defaultReminder15mFor`) through the type switcher to
 *     this helper. The honesty it was buying is bought instead by
 *     `showNoneSelectedWarning`, which fires on exactly the state rule 1 used to
 *     paper over — "Select at least one time, or no reminder will be sent."
 *     Telling the user is better than choosing for them, and it is what the edit
 *     form already had to do for a hydrated row it must not auto-correct.
 *  2. the last checked box turned off while the master is on AND `reminderAtDue`
 *     is ALSO off ⇒ master off. The `reminderAtDue` clause is load-bearing: this
 *     rule exists because "no earlier reminders" used to mean "silent", and it
 *     no longer does. Flipping the master off while the at-due alert is armed
 *     would discard an alert the user never asked to lose.
 *  3. master turned off by hand ⇒ the four values are left ALONE, so toggling
 *     back on restores the previous selection, whatever it was — with rule 1
 *     gone that is now unconditional. NOTHING clears them, here or at save time:
 *     `reminderFlagsForSave` used to, which broke this rule as soon as the modal
 *     was reopened. Silence is `notifications_enabled`'s job — every cron
 *     selector filters on it.
 */
export function nextReminderControlState(
  current: ReminderControlState,
  field: ReminderControlField,
  value: boolean,
  isMedication: boolean
): ReminderControlState {
  const next: ReminderControlState = { ...current, [field]: value };
  if (isMedication) return next;

  // Rule 1 is gone: the master NEVER checks an earlier reminder, in either
  // direction. Turning it on over an entry where nothing would fire leaves the
  // four boxes exactly as the user left them and lets `showNoneSelectedWarning`
  // say so out loud. Rule 3 — turning it off touches nothing — is the same
  // statement, and is now all this branch does.
  if (field === 'notificationsEnabled') return next;

  // Rule 2 — only on the way down, so checking a box never touches the master,
  // and only into REAL silence: an armed at-due alert still notifies.
  if (
    !value &&
    field !== 'reminderAtDue' &&
    next.notificationsEnabled &&
    !next.reminderAtDue &&
    noEarlierRemindersIn(next)
  ) {
    return { ...next, notificationsEnabled: false };
  }
  return next;
}

interface AddEventDraft {
  eventType: EventType;
  title: string;
  dosage: string;
  dateStr: string;
  timeStr: string;
  endTimeStr: string;
  location: string;
  description: string;
  assignedTo: string | null;
}

/**
 * The occurrence the user opened, with its SERIES CONTENT (title, notes,
 * location, assignee, reminders — `SERIES_ROOT_CONTENT_FIELDS`) replaced by the
 * root's. Identity, dates and completion stay the occurrence's own: the form
 * still knows which row was opened, and the schedule hydrates from the root
 * separately (`useSeriesRoot` inside the form).
 *
 * Why: a completed or past occurrence can be its own frozen child row that
 * KEEPS the values it had on that day. Edits always save to the ROOT, so
 * hydrating the form from that snapshot would push the day's stale title (etc.)
 * back onto every upcoming occurrence.
 *
 * A root without content (an older narrowed shape) contributes nothing. A
 * field the root leaves `undefined` keeps the occurrence's value; an explicit
 * `null` is the root's real answer and wins.
 */
export function withSeriesContent(
  event: CalendarEvent,
  root: SeriesRoot | CalendarEvent
): CalendarEvent {
  if (root === event || !('title' in root) || root.title === undefined) return event;
  const merged: CalendarEvent = { ...event };
  const target = merged as unknown as Record<string, unknown>;
  const source = root as unknown as Record<string, unknown>;
  for (const field of SERIES_ROOT_CONTENT_FIELDS) {
    if (source[field] !== undefined) target[field] = source[field];
  }
  return merged;
}

/**
 * HYDRATION GATE for editing a series from one of its occurrences.
 *
 * The form's fields are one-shot `useState` initializers, so they must be
 * seeded from the ROOT on first render — never rendered from the occurrence
 * and swapped later. While an occurrence's root is still resolving
 * (`useSeriesRoot` → `undefined`) this renders a loading modal and no form at
 * all, so there is nothing to type into or save. A failed root fetch resolves
 * to the occurrence itself (the hook's documented fallback) rather than
 * locking the user out.
 */
/** The limit each `*TooLong` message names, read from the shared constants so the text cannot drift. */
const VALIDATION_LIMITS: Record<string, number> = {
  titleTooLong: EVENT_FIELD_LIMITS.title,
  descriptionTooLong: EVENT_FIELD_LIMITS.description,
  locationTooLong: EVENT_FIELD_LIMITS.location,
  medicationNameTooLong: MEDICATION_FIELD_LIMITS.name,
  dosageTooLong: MEDICATION_FIELD_LIMITS.dosage,
  reasonTooLong: MEDICATION_FIELD_LIMITS.asNeededReason,
};

export function AddEventModal(props: AddEventModalProps): ReactElement | null {
  const { circleId, event, onClose } = props;
  const { t } = useTranslation(['calendar', 'common']);
  // First run v2: the type switch's current tab. Each tab is a fresh form (keyed below).
  const [switchKind, setSwitchKind] = useState<FormKind>(props.initialType ?? 'medication');
  const switchedRef = useRef(false);
  const showTypeSwitch = !!props.firstRunTypeSwitch && !event;
  // A switch remounts the form (and its dialog, whose own initial focus runs on mount): give the
  // focus back to the tab just chosen AFTER that, so an arrow-key switch keeps focus on the
  // tablist (WCAG 2.4.3) instead of dropping it on the dialog's first control.
  useEffect(() => {
    if (!switchedRef.current) return;
    const id = window.setTimeout(() => {
      document
        .querySelector<HTMLElement>('[data-first-run-type-switch] [role="tab"][aria-selected="true"]')
        ?.focus();
    }, 50);
    return () => window.clearTimeout(id);
  }, [switchKind]);
  const { canEdit } = useCircle(circleId);
  const cachedEvents = useCachedCircleEvents(circleId);
  const { root } = useSeriesRoot(circleId, event, cachedEvents);
  const outerViewerId = useAuthStore((s) => s.user?.id ?? null);
  // Shift mode: given by the shift list, or read off a LINKED task's own fetched `shift` link (so a shift task
  // edited from Tasks / Calendar shows "Whoever is on this shift" instead of a picker that would unlink it).
  const shiftContext = useMemo(
    () =>
      props.shiftContext ??
      (event && event.event_type === 'task'
        ? shiftContextFromLink(event, outerViewerId, props.shiftEditSource ?? 'tasks')
        : null),
    [props.shiftContext, props.shiftEditSource, event, outerViewerId]
  );
  const formEvent = useMemo(
    () => (event && root ? withSeriesContent(event, root) : event),
    [event, root]
  );

  if (!canEdit) return null;
  // One form per type: anything that is not a medication, appointment or task (a shift) has no form here.
  const kind = event ? event.event_type : showTypeSwitch ? switchKind : props.initialType;
  if (kind !== 'medication' && kind !== 'appointment' && kind !== 'task') return null;
  if (event && root === undefined) {
    return (
      <Modal
        title={t('addEvent.editTitle')}
        onClose={onClose}
        closeLabel={t('addEvent.close')}
        size="lg"
      >
        <div className="flex justify-center py-8" data-testid="series-root-loading">
          <Spinner size={28} />
        </div>
      </Modal>
    );
  }
  return (
    <AddEventForm
      // A switch is a fresh form for that type (its own defaults), never a half-converted one.
      key={showTypeSwitch ? kind : undefined}
      {...props}
      event={formEvent}
      kind={kind}
      shiftContext={shiftContext}
      typeSwitch={
        showTypeSwitch
          ? {
              focusOnMount: switchedRef.current,
              onChange: (next) => {
                if (next === kind) return;
                Analytics.firstRunTypeSwitched(kind, next, circleId);
                switchedRef.current = true;
                setSwitchKind(next);
              },
            }
          : undefined
      }
    />
  );
}

function AddEventForm({
  circleId,
  event,
  kind: simpleKind,
  initialProviderId,
  onClose,
  onSaved,
  firstRun: firstRunProp = false,
  entry: entryOrigin = 'other',
  onFirstRunItemSaved,
  firstRunRequired = false,
  onFirstRunRequiredReset,
  firstRunHeaderAction,
  typeSwitch,
  shiftContext,
  shiftWindow,
  onShiftItemSaved,
  onShiftTaskSaved,
  onDeleted,
}: AddEventModalProps & {
  kind: FormKind;
  typeSwitch?: { focusOnMount: boolean; onChange: (next: FormKind) => void };
}): ReactElement | null {
  const { t, i18n } = useTranslation(['calendar', 'common']);
  const { showToast } = useToast();
  // The lapsed-circle notice (owner: Upgrade action; member: read-only note) for a refused hook-less step.
  const { promptLapsed } = usePremiumGate('capacity', { circleId });
  const directRefusals = useRef(new WeakSet<object>());
  const { circle, timezone, canEdit, members } = useCircle(circleId);
  // On a phone the on-screen keyboard covers half the screen: the footer's
  // "what is missing" line steps aside (kept for screen readers) while it is up.

  const createEvent = useCreateEvent(circleId);
  const updateEvent = useUpdateEvent(circleId);
  // The shift-task create mutation lives in a bridge child that mounts ONLY in shift add mode (see
  // `ShiftAddBridge`): the other forms take no extra query hook, so their suites stay as they were.
  const shiftAddRef = useRef<ShiftAddMutation | null>(null);
  const [shiftBusy, setShiftBusy] = useState(false);
  const handleShiftFailure = useHandleShiftFailure();

  const isEditing = !!event;
  // SHIFT MODE (1.4.3): one object, derived once. Every shift branch below reads this and nothing else, so a task
  // without a shift context takes none of them (the payload suites pin that).
  const shiftMode: ShiftTaskContext | null = simpleKind === 'task' ? (shiftContext ?? null) : null;
  const shiftDay = shiftMode?.scheduledDate ?? '';
  // WINDOW MODE (1.4.3): a NEW medication / appointment opened from a shift's "Add to this shift".
  const windowMode: ShiftWindowContext | null = simpleKind !== 'task' && !isEditing ? (shiftWindow ?? null) : null;
  // Edits ALWAYS target the parent series (mobile has no "this event only" edit).
  const targetEventId = isEditing ? event.parent_event_id || event.id : undefined;
  // Editing any instance of a recurring event rewrites the whole series — warn.
  const isRecurringEdit = isEditing && (!!event.parent_event_id || !!event.recurrence_rule);
  // A recurring series can be edited from ANY occurrence, completed and past ones
  // included (owner decision 2026-10-10). The save rewrites the series but the
  // backend leaves completed/past days as they were — say so, calmly, ONCE, above
  // Save (owner 2026-11-08: the same line on the medication, appointment and task
  // forms, in that type's words; no notice card at the top).
  const showSeriesEditNote = isRecurringEdit;
  const seriesEditNoteText = !isEditing
    ? ''
    : event.event_type === 'medication'
      ? t('addEvent.seriesEditNoteMedication')
      : event.event_type === 'appointment'
        ? t('addEvent.seriesEditNoteAppointment')
        : t('addEvent.seriesEditNote');

  // History-based title quick-fill source (QP6) — and the first place the
  // series root is looked for, below. Cache read only, no fetching.
  const cachedEvents = useCachedCircleEvents(circleId);
  // LINKED MEDICATION EDIT (owner decision 2026-12-03): the app asks, the customer decides. On Save, when a name,
  // dose or reminder change could also apply to other linked times with the same dose, `saveOrAsk` asks
  // (utils/linkedMedicationEdit). Read off the COMPLETE roster, never the cached calendar windows.
  const linkedRosterWanted = isEditing && event.event_type === 'medication' && !event.as_needed;
  const {
    roster: medicationRoster,
    pending: medicationRosterPending,
    reload: reloadMedicationRoster,
  } = useMedicationRosterLookup(
    circleId,
    linkedRosterWanted
  );
  const [linkedAsk, setLinkedAsk] = useState<{
    data: CreateEventRequest;
    question: LinkedEditQuestion;
    /** The other times' prescription values, read when the question changes one of them. */
    details: Record<string, TimeDetails | undefined>;
    /** The times this save adds and discontinues, planned on the roster read at Save. */
    times: TimesSave | null;
    /** 1.4.6 H20: when the new repeat starts per time, from the server's dry run (null = no repeat change). */
    firstDays: FirstDayGroup[] | null;
    /** The day the SERVER anchored the new repeat (dry run), or null: an added time under "Only" starts here. */
    anchorDate: string | null;
  } | null>(null);
  /** The roster could not be read and this save could reach other times: Try again / Only this time. */
  const [linkedUnchecked, setLinkedUnchecked] = useState<{
    data: CreateEventRequest;
    withExtraDoses: boolean;
  } | null>(null);
  /**
   * THE ROW THIS FORM EDITS IS THE SERIES ROOT, so its SCHEDULE hydrates from
   * the root — never from the tapped occurrence. The Calendar opens this form
   * with a virtual instance, which carries neither the root's `scheduled_date`
   * (the series anchor) nor `recurrence_days`; hydrating from it showed the
   * occurrence's date and PATCHed it onto the root (moving the whole series'
   * start) and showed a Mon/Wed/Fri series as plain "Weekly". See
   * `useSeriesRoot`. `undefined` = still resolving: the schedule fields stay
   * empty and Save is refused until it lands (the same gate as the timezone).
   */
  const { root: seriesRoot } = useSeriesRoot(circleId, event, cachedEvents);
  const scheduleSource = isEditing ? seriesRoot : null;
  const seriesRootPending = isEditing && seriesRoot === undefined;
  // PK21: editing a row stored WITHOUT a duration. It saves with no end time:
  // no silent 30-minute default on edit, and no "end time required" refusal.
  const isEditingWithoutDuration =
    isEditing && !!scheduleSource && !scheduleSource.duration_minutes;

  const eventType: FormKind = simpleKind;
  const firstRun = firstRunProp && simpleKind === 'medication';
  /** First run v2: any of the three types (defaults, "Skip for now"); the header stays medication-only. */
  const firstRunMode = firstRunProp && !event;
  const [title, setTitle] = useState(event?.medication_name || event?.title || '');
  const [dosage, setDosage] = useState(event?.medication_dosage ?? '');
  /** The RxNorm row behind a PICKED medication name; `null` once it is hand-edited. */
  const [selectedDrug, setSelectedDrug] = useState<DrugSearchResult | null>(null);
  /**
   * The "Use "x" as typed" row was chosen and the name not edited since (feeds
   * `med_name_suggestion_outcome`). Cleared by any keystroke or a picked suggestion.
   */
  const usedAsTypedRef = useRef(false);
  /**
   * The VIEWER-frame values the form's inputs hold, converted OUT of the
   * recipient frame the event is stored in. This is the exact inverse of the
   * save below — see utils/recipientEventDate.
   *
   * Keyed on `timezone` as well as `event` because `useCircle` reports `null`
   * until the circle detail query lands. A one-shot
   * useState would hydrate through the WRONG ZONE and never correct itself, and
   * since the save converts with the RESOLVED zone that is a mixed-frame round
   * trip: it would move the very dose the user opened without editing. The
   * resync effect below closes that.
   *
   * Creating: default to the CARE RECIPIENT's today (user-approved 2026-10-01),
   * so a date-only task for a recipient far ahead of / behind the caregiver
   * lands on the recipient's today. (History: it was the recipient's today, then
   * the viewer's; the viewer's default put a Midway caregiver's task for a
   * Kiritimati recipient a day before the recipient's today.)
   */
  const hydrated = useMemo<ReturnType<typeof eventDatesFromApi>>(() => {
    if (event) {
      // GATE: no recipient zone yet means no frame to convert OUT of, so the
      // fields stay EMPTY rather than being filled through a guessed zone. The
      // resync effect below refills them the moment the real zone lands (the
      // modal renders nothing until then — `canEdit` is false while loading).
      // Same for a series root still being resolved (`scheduleSource`
      // undefined): empty, never the occurrence's date standing in for it.
      if (!timezone || !scheduleSource) {
        return { dateStr: '', timeStr: '', recurrenceEndDateStr: '' };
      }
      return eventDatesFromApi({
        scheduledDate: scheduleSource.scheduled_date,
        scheduledTime: scheduleSource.scheduled_time ?? null,
        recurrenceEndDate: scheduleSource.recurrence_end_date ?? null,
        timezone,
      });
    }
    return {
      // The CARE RECIPIENT's today; '' while the zone is still loading (the same
      // gate as an edit), so no wrong day is shown and then replaced. The resync
      // effect below fills it the moment the zone lands.
      // Shift mode: the shift's own day (the date is locked to it).
      dateStr: shiftDay ? (timezone ? shiftDay : '') : defaultNewEventDate(timezone),
      timeStr: '',
      recurrenceEndDateStr: '',
    };
  // The shift's day is a primitive: the whole context object may be a fresh reference on a parent re-render.
  }, [event, timezone, scheduleSource, shiftDay]);

  const [dateStr, setDateStr] = useState(hydrated.dateStr);
  const [timeStr, setTimeStr] = useState(hydrated.timeStr);
  /**
   * The exact instant a time chip filled the fields with (see `chooseTimeChip`). The fields alone are the
   * viewer's wall clock, which cannot name the SECOND reading of a repeated (fall-back) hour; an edit's
   * hydrated time has the same problem and carries `hydrated.instant`. Either is passed to every
   * conversion as `heldInstant`, which only applies while the fields still read exactly that instant.
   */
  const [chipInstant, setChipInstant] = useState<Date | null>(null);
  const heldInstant = chipInstant ?? hydrated.instant ?? null;
  /**
   * The STORED pair an edit opened with and the instant it names (BC-2). While the fields still read that instant the
   * save sends the stored strings verbatim, so a time inside the circle's spring-forward gap (02:30 stored, 03:30 on
   * the clock) is not "rescheduled" by an untouched save. See `eventDatesForApi`.
   */
  const heldStored = useMemo(
    () =>
      event && scheduleSource?.scheduled_time && hydrated.instant
        ? {
            scheduledDate: scheduleSource.scheduled_date,
            scheduledTime: scheduleSource.scheduled_time,
            instant: hydrated.instant,
          }
        : null,
    [event, scheduleSource?.scheduled_date, scheduleSource?.scheduled_time, hydrated.instant]
  );
  const [endTimeStr, setEndTimeStr] = useState(() => {
    // `duration_minutes` is a DELTA, so it is frame-independent: the viewer's
    // end time is the viewer's start time plus the duration. Derived from the
    // hydrated (viewer-frame) start, never from the stored recipient string.
    if (!hydrated.timeStr || !scheduleSource?.duration_minutes) return '';
    return endTimeForDuration(hydrated.timeStr, scheduleSource.duration_minutes);
  });
  const [location, setLocation] = useState(event?.location ?? '');
  /**
   * The appointment's doctor (notes by doctor). An edit starts from the STORED
   * link and echoes it on every save, so a doctor removed since keeps its link
   * unless the user changes it. null = None.
   */
  const storedProviderId = event?.provider_id ?? null;
  const [providerId, setProviderId] = useState<string | null>(
    isEditing ? storedProviderId : (initialProviderId ?? null)
  );
  /** Whose address filled the location (for the hint); cleared when the user types there. */
  const [locationFilledFrom, setLocationFilledFrom] = useState<string | null>(null);
  // A doctor preselected by the caller (the doctor's own Visits & notes page):
  // once its row arrives, its address fills the empty location, as if picked.
  // Reads the cache DoctorField already fills (same query key: no extra request).
  const presetProviders = useProviders(circleId, {
    includeArchived: true,
    enabled: !isEditing && !!initialProviderId,
  });
  const presetApplied = useRef(false);
  const [description, setDescription] = useState(event?.description ?? '');
  const [assignedTo, setAssignedTo] = useState<string | null>(event?.assigned_to ?? windowMode?.covererId ?? null);

  // An edit hydrates from the stored rule; a create may carry the wizard's
  // hand-off answer. `parseRecurrence` maps null/undefined to 'none', so an
  // ordinary create is unchanged.
  //
  // An edit reads the rule AND day set off the series root (see
  // `scheduleSource`); while the root is still resolving it starts from the
  // occurrence's rule and the resync effect below corrects it once it lands.
  const initialRecurrenceState = event
    ? parseRecurrence(
        scheduleSource ? scheduleSource.recurrence_rule : event.recurrence_rule,
        scheduleSource ? scheduleSource.recurrence_days : null
      )
    : parseRecurrence(undefined);
  // AS NEEDED is a property of the row, not of a rule: an as-needed medication
  // has none, so `parseRecurrence` would call it "Never". Opening one
  // for edit starts (and stays) on `as_needed`; `isAsNeededEdit` locks it.
  const isAsNeededEdit = isEditing && event.as_needed === true;
  const [recurrence, setRecurrence] = useState<RecurrenceChoice>(
    isAsNeededEdit
      ? 'as_needed'
      : // A new simple medication starts on "Every day": the pills below always have one answer. An edit
        // keeps its stored rule.
        windowMode
        ? // "Add to this shift" saves ONE-TIME (no repeat controls, no recurrence keys).
          'none'
        : !isEditing && simpleKind === 'medication'
          ? 'daily'
          : initialRecurrenceState.choice
  );
  const [asNeededReason, setAsNeededReason] = useState(event?.as_needed_reason ?? '');

  // ── More details: photo, refill tracking, prescription details (mobile parity, owner 2026-11-08) ──
  // An EDIT hydrates them from the single-event GET (the events list omits these columns). Until that lands
  // (or when it fails) the save sends NONE of these keys: an update is a partial patch, so the stored
  // values stay, instead of the form's empty defaults overwriting them (`medicationDetailsPayload`).
  const [medDetails, setMedDetails] = useState<MedicationDetailsState>(EMPTY_MEDICATION_DETAILS);
  const [medHydration, setMedHydration] = useState<MedicationDetailsHydration | null>(null);
  const editsMedication = isEditing && event.event_type === 'medication';
  // ── EDIT MEDICATION, FOLDED (1.4.6, owner approval 12-05, V2: docs/mocks-146/edit-times/12-*) ──
  // When? and What time? fold into summary rows like Reminders; What time? holds every time of the medication
  // (`MedicationTimesEditor`). Edit only (a new medication is unchanged), scheduled only (as needed has no time).
  const foldedEdit = editsMedication && !isAsNeededEdit && simpleKind === 'medication' && !windowMode && !shiftMode;
  const timesFacts = useMemo(
    () =>
      foldedEdit && event && timezone
        ? editTimesFacts(medicationRoster, event, getDateInTimezone(timezone))
        : null,
    [foldedEdit, event, timezone, medicationRoster]
  );
  /** Discontinues and new times waiting for Save. Nothing is sent before it. */
  const [pendingTimes, setPendingTimes] = useState<PendingTimes>(NO_PENDING_TIMES);
  const [whenOpen, setWhenOpen] = useState(false);
  const [timesOpen, setTimesOpen] = useState(false);
  /** A time Change time / Add a time refused (already in the list), as the viewer reads it. */
  const [timesDuplicate, setTimesDuplicate] = useState<string | null>(null);
  /** The When? summary as the edit opened (its "Was:" line); taken once the stored schedule has hydrated. */
  const whenInitialRef = useRef<string | null>(null);
  /** The opened time's prescription values as they loaded: "All" copies only the ones this save changed. */
  const storedDetailsRef = useRef<Record<'prescriber_name' | 'pharmacy_name' | 'pharmacy_phone' | 'rx_number', string | null> | null>(null);
  /** The opened time's pill fields as they loaded: the save question lists the ones this save changed. */
  const storedPillsRef = useRef<OpenedStored>({});
  const [medDetailsLoad, setMedDetailsLoad] = useState<'ready' | 'loading' | 'error'>(
    editsMedication ? 'loading' : 'ready'
  );
  /** A newly picked photo, uploaded after the save (mobile's order). */
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoObjectUrl, setPhotoObjectUrl] = useState<string | null>(null);
  /** The stored photo's SIGNED url: component state only, never the query cache. */
  const [storedPhotoUrl, setStoredPhotoUrl] = useState<string | null>(null);
  /** "Remove photo" on a stored photo: the save then deletes it. */
  const [photoRemoved, setPhotoRemoved] = useState(false);
  useEffect(() => {
    if (!editsMedication || !targetEventId) return;
    let cancelled = false;
    getMedicationFormDetails(circleId, targetEventId)
      .then(({ details, photoUrl }) => {
        if (cancelled) return;
        const hydrated = medicationDetailsFromEvent(details);
        storedDetailsRef.current = {
          prescriber_name: details.prescriber_name ?? null,
          pharmacy_name: details.pharmacy_name ?? null,
          pharmacy_phone: details.pharmacy_phone ?? null,
          rx_number: details.rx_number ?? null,
        };
        // The single-event GET carries every pill column (`quantity_remaining` too).
        storedPillsRef.current = details as OpenedStored;
        setMedDetails(hydrated.state);
        setMedHydration(hydrated.hydration);
        setStoredPhotoUrl(photoUrl);
        setMedDetailsLoad('ready');
      })
      .catch(() => {
        if (!cancelled) setMedDetailsLoad('error');
      });
    return () => {
      cancelled = true;
      setStoredPhotoUrl(null);
    };
  }, [editsMedication, circleId, targetEventId]);
  useEffect(
    () => () => {
      if (photoObjectUrl) URL.revokeObjectURL(photoObjectUrl);
    },
    [photoObjectUrl]
  );
  function pickPhoto(file: File): void {
    setPhotoFile(file);
    setPhotoObjectUrl(URL.createObjectURL(file));
  }
  function removePhoto(): void {
    setPhotoFile(null);
    setPhotoObjectUrl(null);
    if (storedPhotoUrl) setPhotoRemoved(true);
  }
  const photoPreviewUrl = photoObjectUrl ?? (photoRemoved ? null : storedPhotoUrl);
  const [daysOn, setDaysOn] = useState(initialRecurrenceState.daysOn);
  const [daysOff, setDaysOff] = useState(initialRecurrenceState.daysOff);
  /** The "Days of the week" selection, 0=Sun..6=Sat (used only in that mode). */
  const [recurrenceDays, setRecurrenceDays] = useState<number[]>(initialRecurrenceState.days);
  /** Has the user touched the Repeat controls? Then the root resync keeps off. */
  const recurrenceTouched = useRef(false);
  /** The same fact as state, for what the form SHOWS (a ref change does not re-render). */
  const [recurrenceTouchedShown, setRecurrenceTouchedShown] = useState(false);
  const touchRecurrence = (): void => {
    recurrenceTouched.current = true;
    setRecurrenceTouchedShown(true);
  };
  const [recurrenceEndDate, setRecurrenceEndDate] = useState(hydrated.recurrenceEndDateStr);

  // The six reminder switches hydrate from the event itself — the list response
  // carries all of them (see the block on `CalendarEvent`). NO CAST: this save
  // rewrites every one of them, so the read has to be the one `tsc` checks.
  const reminders: Partial<CalendarEvent> = event ?? {};
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    reminders.notifications_enabled ?? true
  );
  /**
   * The anchor alert, ON by default for EVERY event type.
   *
   * `?? true` is the only defensible fallback: `CalendarEvent` (the list read
   * type) does not carry the reminder flags, and a row written before this
   * column existed — or an API response from a build that predates it — simply
   * omits the key. The column is `NOT NULL DEFAULT TRUE`, so the server WILL
   * send that alert; defaulting the switch to off would show the user a state
   * the backend disagrees with, and an untouched Save would then write the
   * disagreement back as fact.
   */
  const [reminderAtDue, setReminderAtDue] = useState(reminders.reminder_at_due ?? true);
  const [reminder24h, setReminder24h] = useState(reminders.reminder_24h ?? false);
  const [reminder1h, setReminder1h] = useState(reminders.reminder_1h ?? false);
  const [reminder30m, setReminder30m] = useState(reminders.reminder_30m ?? false);
  /**
   * "15 minutes before" — OFF on a fresh form of EVERY type, and whatever the
   * row actually holds on an existing one. Both rules live in
   * `defaultReminder15mFor` / `hydratedReminder15m`, which mobile mirrors by
   * name; read the note there before changing either.
   */
  const [reminder15m, setReminder15m] = useState(
    hydratedReminder15m(eventType, reminders.reminder_15m)
  );
  /**
   * Has the user touched the reminder controls? Governs the type-switch
   * default below — once they have expressed a preference, it is theirs.
   */
  const remindersTouched = useRef(false);
  /**
   * An "Any time" task / appointment is saved with its reminders CLEARED (reminderFlagsForSave: never a
   * reminder without a time). So when an edit of such a row gets its first time here and all five flags
   * read off, the new-entry defaults come back (at the scheduled time on), shown live in the Reminders
   * card before Save, instead of the newly timed entry staying silent. A row whose stored flags are not
   * all off (saved before 2026-11-16) keeps them. Once per form. Mobile twin: AddEventScreen.
   */
  const untimedStoredRowRef = useRef(
    isEditing && (eventType === 'task' || eventType === 'appointment') && !event?.scheduled_time
  );
  useEffect(() => {
    if (!timeStr.trim() || !untimedStoredRowRef.current) return;
    untimedStoredRowRef.current = false;
    if (reminderAtDue || reminder24h || reminder1h || reminder30m || reminder15m) return;
    setReminderAtDue(true);
    setReminder15m(defaultReminder15mFor(eventType));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fires on the time arriving, reads the flags as they are then
  }, [timeStr]);

  const [errors, setErrors] = useState<FieldErrors>({});

  // `medication_form_abandoned` bookkeeping: when the form opened, the last
  // field the user touched, whether it was saved, and whether it already fired
  // (once per form session). Refs, not state: none of it renders.
  const openedAtRef = useRef(Date.now());
  const lastFieldRef = useRef<AbandonField>('none');
  const savedRef = useRef(false);
  const abandonReportedRef = useRef(false);

  // PK9: a NEW event survives a forced sign-out (sessionStorage, same user,
  // 30 min). The core fields only; recurrence/reminder choices are cheap to
  // redo and tie to rules that must be re-derived. Edits are not drafts.
  // Window mode ("Add to this shift") keeps no draft: a restore would write its own day under the locked tile, and a
  // window draft would restore into the next plain form (Fable S4; mobile parity).
  useSessionDraft<AddEventDraft>(
    isEditing || windowMode ? null : `calendar:addEvent:${circleId}:${eventType}`,
    () =>
      title.trim() || dosage.trim() || location.trim() || description.trim()
        ? {
            eventType,
            title,
            dosage,
            dateStr,
            timeStr,
            endTimeStr,
            location,
            description,
            assignedTo,
          }
        : null,
    (d) => {
      setTitle(d.title);
      setDosage(d.dosage);
      setDateStr(d.dateStr);
      setTimeStr(d.timeStr);
      setEndTimeStr(d.endTimeStr);
      setLocation(d.location);
      setDescription(d.description);
      setAssignedTo(d.assignedTo);
    }
  );
  // Payload held while the past-time notice is showing (mobile GAP #4 parity):
  // a medication scheduled for TODAY at a time that already passed gets a
  // lightweight confirm, then proceeds. The two paths mean different things:
  // EDIT ONLY: no roll happens, the row stays on today; the only consequence is that today's
  // reminder will not fire. (Creating shows an inline note instead; see `startsNextDose`.)
  const [pendingPastTime, setPendingPastTime] = useState<CreateEventRequest | null>(null);
  /** BUG 4: the warning before a one-time medication with a past first day is made to repeat (one per Save tap). */
  const [pendingOneOffRepeat, setPendingOneOffRepeat] = useState<{
    data: CreateEventRequest;
    withExtraDoses: boolean;
    firstDay: string;
    bucket: ReturnType<typeof daysSinceBucket>;
  } | null>(null);
  /** The ⓘ explainer behind the Reminders heading (mobile's info bottom sheet). */
  const [showHowItWorks, setShowHowItWorks] = useState(false);
  /** First run v2: "Discard changes?" before the x / Escape drops what was typed. */
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  /**
   * Re-hydrate once the recipient timezone actually resolves.
   *
   * `useCircle` reports `null` until the circle detail
   * query lands, and the useState initializers above run ONCE — hooks execute
   * even on the renders where this component returns null for `!canEdit`. So a
   * modal mounted mid-flight hydrates through the WRONG ZONE and never corrects
   * itself.
   *
   * That is not cosmetic here: the save converts with the RESOLVED zone, so
   * hydrating in one frame and saving in another rewrites the event by the gap
   * between them — permanently, silently, on an event the user only looked at.
   * Mobile gates its save on `!circle` for the same reason; this form is
   * already gated by `canEdit` (false while loading), so the remaining hole was
   * exactly this stale hydration.
   *
   * Untouched fields only: a user who has picked a date or time owns it.
   */
  const datesTouched = useRef(false);
  useEffect(() => {
    if (datesTouched.current) return;
    setDateStr(hydrated.dateStr);
    setTimeStr(hydrated.timeStr);
    setRecurrenceEndDate(hydrated.recurrenceEndDateStr);
    setEndTimeStr(
      hydrated.timeStr && scheduleSource?.duration_minutes
        ? endTimeForDuration(hydrated.timeStr, scheduleSource.duration_minutes)
        : ''
    );
  }, [hydrated, scheduleSource]);

  // The x, Cancel, Escape, browser Back, a route change or a reload ask before dropping what was typed or picked into a
  // NEW item (mobile parity). Prefills and the recipient's day arriving late are not changes; first run has its own.
  const typed = [title, dosage, description, asNeededReason, locationFilledFrom ? '' : location]
    .map((v) => v.trim())
    .join('\n');
  const typedAtOpenRef = useRef<string | null>(null);
  if (typedAtOpenRef.current === null) typedAtOpenRef.current = typed;
  // "Add to this shift" locks the day and sets it itself, so only its times can be the person's.
  const when = [windowMode ? '' : dateStr, timeStr, endTimeStr].join('|');
  const whenAtOpenRef = useRef(when);
  if (!datesTouched.current) whenAtOpenRef.current = when;
  const assigneeAtOpenRef = useRef(assignedTo);
  const leaveGuard = useDiscardChangesGuard(
    !isEditing &&
      !firstRunMode &&
      ((typed !== typedAtOpenRef.current && typed.trim() !== '') ||
        (datesTouched.current && when !== whenAtOpenRef.current) ||
        assignedTo !== assigneeAtOpenRef.current),
    handleClose
  );

  /**
   * Re-hydrate the Repeat controls when the series root resolves AFTER mount
   * (an occurrence whose root was not in the cache). Untouched controls only —
   * the same "a user who has chosen owns it" rule as the dates above.
   */
  useEffect(() => {
    // An as-needed row has no rule to re-derive: leave its locked choice alone.
    if (!event || !scheduleSource || recurrenceTouched.current || event.as_needed === true) return;
    const parsed = parseRecurrence(scheduleSource.recurrence_rule, scheduleSource.recurrence_days);
    setRecurrence(parsed.choice);
    setDaysOn(parsed.daysOn);
    setDaysOff(parsed.daysOff);
    setRecurrenceDays(parsed.days);
  }, [event, scheduleSource]);

  /**
   * Re-apply the fresh-form "15 minutes before" default when the TYPE changes.
   *
   * The initializer above runs ONCE, off the type the modal opened with, and the
   * global Create menu opens with no `initialType` — so every type switch is a
   * form the default was computed for under a different type. The default is
   * currently the same for all three (`defaultReminder15mFor` returns false), so
   * this is inert today; it stays because the call site is real. A per-type
   * default reintroduced in the helper has to be re-applied HERE, and it was
   * this exact site being written inline, out of sync with the initializer, that
   * produced the asymmetry this change removes.
   *
   * Creating only, and only while the user has not touched the controls: an
   * edit hydrates from stored flags, and a chosen preference outranks a default.
   *
   * Only `reminder15m` is re-defaulted here. `reminderAtDue` starts true for
   * every type and has no per-type default to re-apply, so a switch of the type
   * selector can never walk over an explicit choice — and `remindersTouched`
   * (set by every `changeReminder` call) guards the whole effect regardless.
   */
  useEffect(() => {
    if (isEditing || remindersTouched.current) return;
    setReminder15m(defaultReminder15mFor(eventType));
  }, [eventType, isEditing]);

  // Keep the assignee selection valid as members load.
  useEffect(() => {
    if (assignedTo && !members.some((m) => m.id === assignedTo)) {
      setAssignedTo(null);
    }
  }, [assignedTo, members]);

  const isMedication = eventType === 'medication';

  // Which field the user changed last, for `medication_form_abandoned`.
  useNoteFieldChange(lastFieldRef, title, 'name');
  useNoteFieldChange(lastFieldRef, dosage, 'dosage');
  useNoteFieldChange(lastFieldRef, timeStr, 'time');
  useNoteFieldChange(lastFieldRef, recurrence, 'repeat');
  useNoteFieldChange(lastFieldRef, recurrenceEndDate, 'repeat');
  useNoteFieldChange(lastFieldRef, location, 'more_details');
  useNoteFieldChange(lastFieldRef, description, 'more_details');
  useNoteFieldChange(lastFieldRef, notificationsEnabled, 'more_details');
  // Same idea for `appointment_form_abandoned`.
  const apptLastFieldRef = useRef<AppointmentAbandonField>('none');
  useNoteFieldChange(apptLastFieldRef, title, 'title');
  useNoteFieldChange(apptLastFieldRef, dateStr, 'date');
  useNoteFieldChange(apptLastFieldRef, timeStr, 'time');
  useNoteFieldChange(apptLastFieldRef, assignedTo, 'who');
  useNoteFieldChange(apptLastFieldRef, location, 'more_details');
  useNoteFieldChange(apptLastFieldRef, description, 'more_details');
  useNoteFieldChange(apptLastFieldRef, providerId, 'more_details');
  useNoteFieldChange(apptLastFieldRef, recurrence, 'more_details');

  // ── Form funnel (docs/plans/simple-ui-1-3-1.md) ────────────────────────────
  // `entry_form_opened` once per CREATE session; each step completes once.
  // Enums only, no circle_id.
  const openedReportedRef = useRef(false);
  useEffect(() => {
    if (isEditing || openedReportedRef.current) return;
    openedReportedRef.current = true;
    Analytics.entryFormOpened({ type: eventType, entry: entryOrigin });
    // Once per mount: the type/entry at open time are what the funnel wants.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const stepsDoneRef = useRef(new Set<EntryFormStep>());
  function completeStep(step: EntryFormStep): void {
    if (isEditing || stepsDoneRef.current.has(step)) return;
    // The task funnel is the simple task form's (a full-layout task has no such steps).
    const funnelType =
      eventType === 'medication' ||
      eventType === 'appointment' ||
      (eventType === 'task' && simpleKind === 'task');
    if (!funnelType) return;
    stepsDoneRef.current.add(step);
    Analytics.entryFormStepCompleted({ type: eventType, step });
  }
  // `large_text_layout` for the two simple forms (once per screen per session).
  // The task form has no `large_text_layout` screen of its own (the enum is shared with mobile).
  const largeText = useLargeTextLayoutEvent(
    simpleKind === 'appointment' ? 'appt_form' : 'med_form',
    simpleKind === 'medication' || simpleKind === 'appointment'
  );
  // The simple forms' "More details": collapsed by default, on new AND edit (owner 2026-11-10, build 11: edit is
  // new, pre-filled). The panel stays mounted; this only shows it. A refused save that errors a field inside it
  // opens it (`revealErrorFields`), and so does a doctor preset filling the location.
  const [moreOpen, setMoreOpen] = useState(false);
  // The simple forms' "Reminders" row (owner 2026-11-10, second pass): an accordion. Tapping it expands the
  // full Reminders card inline, directly under the row, and tapping again folds it; it never routes the
  // user down the page. Collapsed by default on new and edit (no save error lives inside the card: the
  // validator never errors a reminder field, so nothing has to force it open).
  const [remindersOpen, setRemindersOpen] = useState(false);
  // THE NUDGE (owner 2026-11-10, build 11): after an expand, the card's first control (the "Enable
  // notifications" switch) is brought into view with `block: 'nearest'`, so the page moves only by what is
  // hidden (behind the pinned footer or below the dialog's fold), never when it already shows, and never past
  // the row (it sits directly above the switch). Instant under Reduce Motion. A counter: it runs after the
  // commit that unhides the panel (a hidden element has no box to scroll to). Focus stays on the row.
  const [remindersNudge, setRemindersNudge] = useState(0);
  useEffect(() => {
    if (!remindersNudge) return;
    document
      .getElementById('notifications_enabled')
      ?.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }, [remindersNudge]);
  // The medication's "Other…" time picker: which time it is setting. `primary` = the form's own time (an edit, or
  // a new medication with no time yet); a number = that extra dose (a new medication's next time). Set when the
  // picker opens; `null` = decide on the first pick.
  const [otherTarget, setOtherTarget] = useState<'primary' | number | null>(null);
  /**
   * "9:00 AM is already a dose time" (owner 2026-11-11, mobile parity): a custom pick on dose `slot` (0 = the form's
   * own time; `extraTimes.length + 1` = a new one) landed on `time` (the circle's clock), which the medication already
   * has, so nothing changed. Kept only while the doses are the ones it was said about (`signature`); the picker that
   * tried it shows `time`, so the next column click builds on what was dialled.
   */
  const [doseDuplicate, setDoseDuplicate] = useState<{ slot: number; time: string; signature: string } | null>(
    null
  );
  // The task / appointment forms' "Pick a time" (reveals the time tiles) and every simple form's "Custom…"
  // (reveals the rarer repeat rules). One form is mounted at a time, so they share the state.
  // First run v2 (owner 2026-11-22): a NEW appointment / task opens on "Pick a time" with no time in it, so the
  // user picks one (see `firstRunNeedsTime`). Everywhere else the form opens on "Any time", as before.
  const [pickTimeOpen, setPickTimeOpen] = useState(firstRunMode && !isMedication);
  const [taskCustomOpen, setTaskCustomOpen] = useState(false);
  // "+ Another dose" (NEW medication only): extra dose times, viewer-frame HH:MM. Each one is saved
  // as its OWN medication row after the primary (the same sequence as mobile's AddEventScreen and
  // the first-run wizard), pointing at the primary's bottle through `refill_group_id`.
  // The extra doses of a NEW medication: the viewer-frame clock the save converts, and the exact INSTANT it was
  // made from (a chip / the picker) when known. The clock alone cannot name the SECOND reading of the viewer's
  // repeated (fall-back) hour; `instant` rides alongside so the save does (see `extraDoseForApi`).
  const [extraDoses, setExtraDoses] = useState<Array<{ time: string; instant: Date | null }>>([]);
  const extraTimes = useMemo(() => extraDoses.map((d) => d.time), [extraDoses]);
  /** The medication has NO schedule: no date, time, repeat, end date or reminders. */
  const isAsNeeded = isMedication && recurrence === 'as_needed';
  const isPending = createEvent.isPending || updateEvent.isPending || shiftBusy;
  /**
   * The primary plus each filled extra dose time on a create; on an edit (1.4.6) every active time of the
   * medication after Save, once the list is known (1 while it is not).
   */
  const doseTimeCount = timesFacts
    ? timesAfter(timesFacts, pendingTimes)
    : 1 + extraTimes.filter((time) => time !== '').length;
  const pillsCountable = isCountableForm(selectedDrug?.dosageForm);
  const derivedPerDay = derivedPillsPerDay(medDetails.pillsPerDose, doseTimeCount);
  const supplyRate = daysSupplyRate({
    isEditing,
    derivedPillsPerDay: derivedPerDay,
    storedPillsPerDay: medHydration?.storedPillsPerDay ?? null,
    pillsPerDose: medDetails.pillsPerDose,
    hydratedPillsPerDose: medHydration?.hydratedPillsPerDose ?? '',
  });

  // ── Reminder messaging (display only — never changes what gets saved) ──────
  // Backend notification semantics are ASYMMETRIC by event type, and the four
  // reminder_* checkboxes alone do not tell that story:
  //   medication → notifications_enabled ALSO drives the whole escalation chain
  //     (care recipient at 15 min late, caregivers at 30, the whole circle at an
  //     hour). None of that reads the reminder_* flags, so unchecking all four
  //     still leaves the missed-dose alerts intact.
  //   task / appointment → no escalation chain; reminder_at_due plus the four
  //     earlier flags are the whole story.
  // What both types now share is the ANCHOR: reminder_at_due sends the alert AT
  // the scheduled time for every type, so "all four earlier reminders off" is no
  // longer a synonym for "silent".
  const noEarlierReminders = !reminder24h && !reminder1h && !reminder30m && !reminder15m;
  // NOT DEAD CODE. The sync rules make "master on + everything off" unreachable
  // by INTERACTION for task/appointment, but it is still reachable by HYDRATION:
  // a task/appointment saved before those rules existed can carry
  // notifications_enabled = true with every flag false, and the edit modal opens
  // straight into it. We deliberately do NOT auto-correct on hydrate — that would
  // silently mutate a saved entry the user never touched — so this warning is the
  // safety net for that one path.
  //
  // GATED ON reminderAtDue. "no reminder will be sent" is simply FALSE while the
  // at-due alert is armed, and a warning that cries wolf trains users to ignore
  // the one case that matters.
  const showNoneSelectedWarning =
    !isMedication && notificationsEnabled && noEarlierReminders && !reminderAtDue;
  const remindersOffNote = notificationsEnabled
    ? null
    : t(isMedication ? 'addEvent.reminders.offMedication' : 'addEvent.reminders.offGeneric');

  // ON A SELF-CARE CIRCLE THE OWNER *IS* THE CARE RECIPIENT.
  //
  // The escalation line names who gets pinged first, and "the care recipient
  // after 15 minutes" reads as a third party to the one person it is actually
  // describing. Mobile has branched this since the chain shipped
  // (AddEventScreen's `circle?.is_self_care` ternary); web never did, and this
  // is the only place in the webapp that was still missing the flag — it is
  // already threaded through CreateCircleModal, InviteMemberModal and CareTeam.
  //
  // DISPLAY ONLY. The push itself has always been right: the tier selectors
  // return `is_self_care` and `backend/src/routes/notifications.ts` picks the
  // recipient from it, so this corrects what the form SAYS, not what it sends.
  const isSelfCare = circle?.is_self_care === true;
  const escalationNote = t(
    isSelfCare ? 'addEvent.reminders.escalationSelf' : 'addEvent.reminders.escalation'
  );

  // THE ANCHOR IS OFF AND NOTHING EARLIER IS PICKED — a state `atTimeOff` lies
  // about, because it points at "the earlier reminders you pick below" when the
  // user has picked none.
  //
  // For a task `showNoneSelectedWarning` above already covers it. A MEDICATION
  // never reaches that warning (it is `!isMedication`) and the omission was
  // correct as far as it went: the escalation chain hangs off
  // notifications_enabled alone, so the dose is not silent. But the only thing
  // left to fire is a MISSED-dose follow-up — the first thing anyone hears is
  // "this is 15 minutes late", which is the exact inversion the at-due anchor
  // was added to fix. Saying so is the honest version of `atTimeOff` here.
  const showNoEarlierBeforeDose =
    isMedication && notificationsEnabled && !reminderAtDue && noEarlierReminders;

  /** Apply one reminder toggle through the sync rules. */
  function changeReminder(field: ReminderControlField, value: boolean): void {
    // A deliberate choice outranks the type-switch default above.
    remindersTouched.current = true;
    const next = nextReminderControlState(
      { notificationsEnabled, reminderAtDue, reminder24h, reminder1h, reminder30m, reminder15m },
      field,
      value,
      isMedication
    );
    setNotificationsEnabled(next.notificationsEnabled);
    setReminderAtDue(next.reminderAtDue);
    setReminder24h(next.reminder24h);
    setReminder1h(next.reminder1h);
    setReminder30m(next.reminder30m);
    setReminder15m(next.reminder15m);
  }

  // ── Dual-timezone conversion (mirrors mobile's getTimezoneConversionText) ──
  //
  // Shown ONLY when the viewer and the recipient are actually in different
  // zones. Single-zone circles are the overwhelming majority and get one time
  // and no zone-label clutter.
  //
  // Gated on the OFFSET, never on the zone NAMES: ICU resolves TZ=Asia/Kolkata
  // to the legacy alias Asia/Calcutta, so a name compare would light this hint
  // up on a circle that is not dual-zone at all.
  const deviceTimezone = getDeviceTimezone();
  const hourCycle = useHourCycle();
  //
  // Evaluated at the EVENT's instant, not at `new Date()`. Two zones can agree
  // today and differ on the date being scheduled: Phoenix and Denver are both
  // -07:00 in January and -07:00/-06:00 in July. A now-based gate meant a
  // Phoenix caregiver scheduling a July event for a Denver recipient saw NO
  // hint while `eventDatesForApi` still shifted the stored time by an hour —
  // the conversion happening silently is precisely the failure the hint exists
  // to prevent. `dateStr` therefore belongs in the deps.
  //
  // GATED on the zone rather than defaulted: with no recipient zone yet there
  // is nothing to compare against, and a fallback would claim "your clock
  // differs from theirs" (or, worse, that it does NOT) off a guess.
  const showDualTimezone = useMemo(
    () =>
      !!timezone &&
      timezonesAreDifferent(
        deviceTimezone,
        timezone,
        dateStr ? viewerInstant(dateStr, timeStr || '12:00', heldInstant) : undefined
      ),
    [deviceTimezone, timezone, dateStr, timeStr, heldInstant]
  );
  // The recipient's zone by NAME — its city ("New York", "Ciudad de México"),
  // localised for the reader. Bare rather than parenthesised: both places this
  // is used already supply their own brackets, and the conversion line below
  // ends in a parenthetical day indicator it must not collide with.
  // Empty until the zone resolves — the only consumers are the dual-timezone
  // hint and the conversion line, both of which are gated off entirely then,
  // and both already handle a nameless zone (see `withZone` below).
  const recipientZone = timezone ? getTimezoneLabel(timezone) : '';
  const recipientName = circle?.recipient_name;
  // TIPS (docs/plans/tips-whole-picture.md): the first time a person adds a medication / appointment / task. Never an edit, never
  // the shift task form; on the required first run only as the mode allows (see firstRunForm). The form is the one dialog on screen.
  const tipGuideId: GuideId =
    simpleKind === 'medication' ? 'form_medication' : simpleKind === 'appointment' ? 'form_appointment' : 'form_task';
  useTipGuide({
    guide: tipGuideId,
    // The REQUIRED first-run form takes part too (firstRunForm): no marker block there, but only when the mode starts
    // guides by itself (`on`, or `ask` once answered "Show me"); the other first-run steps never run one.
    // An EDIT form never starts a guide by itself (autoStart) but stays registered so "Replay page tips" can start it.
    ready: !shiftMode && canEdit && (!firstRunMode || firstRunRequired),
    autoStart: !isEditing,
    firstRunForm: firstRunMode && firstRunRequired,
    allowedDialogs: 1,
    ctx: tipContext({ canEdit, isSelfCare: circle?.is_self_care === true, name: recipientName ?? '' }),
  });

  /** The label above the time field: "Your time / Margaret's time (New York)". */
  const daysTimezoneNote = recipientName
    ? t('addEvent.daysOfWeek.timezoneNote', { name: recipientName, timezone: recipientZone })
    : t('addEvent.daysOfWeek.timezoneNoteGeneric', { timezone: recipientZone });

  // History-based title quick-fill (QP6) — sourced from the circle's ALREADY CACHED calendar events (no new
  // fetching); generics pad the list.
  const titleSuggestions = useMemo(() => {
    if (isMedication) return [];
    const generics = (eventType === 'appointment' ? APPOINTMENT_TITLE_KEYS : TASK_TITLE_KEYS).map(
      (key) => t(key)
    );
    return deriveTitleSuggestions(cachedEvents, eventType, Date.now(), generics);
  }, [cachedEvents, eventType, isMedication, t]);

  /**
   * The simple task form's "Who's doing it?" tiles (mobile parity): Anyone (unassigned), Me (the signed-in
   * viewer, when a member), then every other member in the circle's order, the care recipient included with
   * the "Care recipient" caption as the tile's second line. The same values as the Assigned-to select.
   */
  const viewerId = useAuthStore((s) => s.user?.id ?? null);
  const taskWhoOptions = useMemo(() => {
    const role = t('members:roles.careRecipient');
    const me = viewerId ? members.find((m) => m.id === viewerId) : undefined;
    const others = members
      .filter((m) => m.id !== viewerId)
      .map((m) => ({
        value: m.id,
        label: m.first_name || m.email.split('@')[0],
        sub: m.is_care_recipient ? role : undefined,
      }));
    return [
      { value: '', label: t('addEvent.anyone') },
      ...(me
        ? [{ value: me.id, label: t('addEvent.simple.me'), sub: me.is_care_recipient ? role : undefined }]
        : []),
      ...others,
    ];
  }, [members, viewerId, t]);

  const recurrenceOptions = useMemo(
    () =>
      // "As needed" is offered on a NEW medication only: it is locked after
      // create, so an edit of a scheduled medication never lists it, and an
      // as-needed one never reaches this Select (see the locked block below).
      RECURRENCE_CHOICES.filter(
        (choice) => choice !== 'as_needed' || (isMedication && !isEditing)
      ).map((choice) => ({
        value: choice,
        label:
          choice === 'none'
            ? t('addEvent.recurrence.never')
            : t(`addEvent.recurrence.${recurrenceKey(choice)}`),
      })),
    [t, isMedication, isEditing]
  );

  // A STORED rule no Repeat option names (an imported `custom:14`, every 14
  // days) parses to 'none', which used to LIGHT "Once" (and read "Never" in the
  // full layout's select) on a series that repeats. While the control is
  // untouched it shows no choice and names the rule instead (mobile parity:
  // AddEventScreen's `how-often-summary`). Display only: the save's
  // `keepUnshownRule` guard below still leaves the rule alone.
  const unshownRuleLabel = useMemo(() => {
    if (!isEditing || event?.as_needed === true || recurrenceTouchedShown) return null;
    if (recurrence !== 'none') return null;
    const rule = scheduleSource?.recurrence_rule ?? null;
    if (!rule || parseRecurrence(rule, scheduleSource?.recurrence_days).choice !== 'none') return null;
    return formatRecurrenceLabel(
      { recurrence_rule: rule, recurrence_days: scheduleSource?.recurrence_days ?? null },
      t,
      i18n.language
    );
  }, [isEditing, event?.as_needed, recurrenceTouchedShown, recurrence, scheduleSource, t, i18n.language]);

  // ── Days of the week ─────────────────────────────────────────────────────
  //
  // Every date below is a NAIVE 'YYYY-MM-DD' in the CARE RECIPIENT's frame —
  // the frame `recurrence_days` is evaluated in (backend `is_recurrence_date`,
  // the crons, the materializer). Weekdays come from `getDayOfWeek` on the
  // string (0=Sun), never `getDay()` on a local Date.
  const language = i18n.language;
  /** The start date the save would send, in the recipient's frame. */
  const recipientStartDate = useMemo(() => {
    if (!timezone || !dateStr) return null;
    try {
      return eventDatesForApi({
        dateStr,
        timeStr: timeStr || null,
        recurrenceEndDateStr: null,
        timezone,
        heldInstant,
        heldStored,
      }).scheduledDate;
    } catch {
      return null;
    }
  }, [timezone, dateStr, timeStr, heldInstant, heldStored]);
  /**
   * The RECIPIENT's wall clock the form's time names (`HH:MM`, what the save sends), or '' with no time
   * or no zone yet. The time chips mean the recipient's clock (mobile parity), so this is what lights one.
   */
  const recipientClock = useMemo(() => {
    if (!timezone || !dateStr || !timeStr) return '';
    try {
      return (
        eventDatesForApi({ dateStr, timeStr, recurrenceEndDateStr: null, timezone, heldInstant, heldStored })
          .scheduledTime ?? ''
      );
    } catch {
      return '';
    }
  }, [timezone, dateStr, timeStr, heldInstant, heldStored]);
  /**
   * The end a duration chip or the default length gives the viewer-frame start `viewerStart`: the full length,
   * an end past midnight carrying to the next day (mobile's rule, no 23:59 cap): see `presetEndTimeStr`.
   */
  function presetEndFor(viewerStart: string, minutes: number): string {
    return presetEndTimeStr(viewerStart, minutes);
  }
  /** The time chip the form's time sits on, or null ("Other time" / no time). */
  const litChip = chipForTime(recipientClock);

  /**
   * FIRST RUN v2 (owner 2026-11-22): NO new item opens with a time selected. The medication tab opens on no
   * chip (2026-11-21); an appointment / task opens on "Pick a time" with an EMPTY time tile ("Choose time"),
   * on the form's normal day (today on the recipient's clock), and the user picks the time. While "Pick a
   * time" is on and no time is set, Save shows the form's existing "time required" error and writes nothing;
   * "Any time" stays an explicit choice. Switching type never seeds a time (each tab is a fresh form).
   */
  const firstRunNeedsTime = firstRunMode && !isMedication && pickTimeOpen && timeStr === '';
  /**
   * SHIFT ADD (1.4.3; owner 2026-11-22: NO new item opens with a time selected): a new shift task opens on the
   * shift's day with NO time and no end. The time is required (no "Any time"); Save without one shows `pickTime`
   * at the time tile and writes nothing. The picker is limited to the shift's window as before.
   */
  const shiftOpenedRef = useRef(false);
  useEffect(() => {
    if (!shiftMode || isEditing || !timezone || shiftOpenedRef.current) return;
    shiftOpenedRef.current = true;
    Analytics.shiftTaskAddOpened({
      source: shiftMode.source,
      shiftRepeats: shiftMode.repeating,
      coverer: shiftMode.coverer,
      // No time is seeded any more: the event keeps its shape, with 'none' (mobile sends the same).
      timeDefault: 'none',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the zone is known
  }, [shiftMode, timezone, isEditing]);
  /**
   * WINDOW MODE (1.4.3; owner 2026-11-22): a medication or appointment added to a shift opens on the shift's day
   * with NO time and no end (an appointment's end follows as start + 30 minutes once a start is picked). The time
   * is required and must be inside the window.
   */
  const windowDefaultRef = useRef(false);
  const windowAbandonedRef = useRef(false);
  useEffect(() => {
    if (!windowMode || !timezone || windowDefaultRef.current || datesTouched.current) return;
    windowDefaultRef.current = true;
    datesTouched.current = true;
    setDateStr(windowMode.scheduledDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the zone is known
  }, [windowMode, timezone]);
  // A linked task opened from the Tasks / Calendar pages (its context came off its own `shift` link). The shift
  // list reports its own taps (it knows linked vs regular and the completed rows).
  const editOpenedRef = useRef(false);
  useEffect(() => {
    if (!shiftMode || !isEditing || editOpenedRef.current) return;
    if (shiftMode.source !== 'tasks' && shiftMode.source !== 'calendar') return;
    editOpenedRef.current = true;
    Analytics.shiftTaskEditOpened({
      source: shiftMode.source,
      linked: true,
      state: event?.completed_at ? 'completed' : 'open',
      recurring: isRecurringEdit,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opened editor
  }, [shiftMode, isEditing]);
  /** Shift mode: the retryable failure line (network / server) and the delete confirm. */
  const [shiftSaveError, setShiftSaveError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  /**
   * CREATE only: this medication's start rolls to the next dose (the backend does it,
   * `medicationStartRoll.ts`) because its time already passed today in the recipient's zone.
   * Drives the inline note under the time field; never blocks Save. One time field on this surface.
   */
  const startsNextDose = useMemo((): boolean => {
    if (isEditing || !isMedication || isAsNeeded || !timezone || !dateStr || !timeStr) return false;
    try {
      const api = eventDatesForApi({
        dateStr,
        timeStr,
        recurrenceEndDateStr: null,
        timezone,
        heldInstant,
      });
      return circleDosePassedToday(api.scheduledDate, api.scheduledTime, timezone);
    } catch {
      return false;
    }
  }, [isEditing, isMedication, isAsNeeded, timezone, dateStr, timeStr, heldInstant]);
  /**
   * The same for an EXTRA dose ("+ Another dose" / a second chip): judged on the circle pair the SAVE sends for it
   * (`extraDoseForApi`: the PRIMARY's circle day at the extra's own circle clock). Re-placing the extra's viewer clock
   * on the primary's VIEWER day instead (what this did before) lands a whole circle day off when the viewer is far
   * from the circle: a Berlin viewer of a New York circle at 12:30 there, Evening (6 PM NY = midnight Berlin, the
   * NEXT viewer day) plus 9:00 AM read 9:00 AM as tomorrow's and never said it had passed.
   */
  const extraDoseStartsNext = useCallback(
    (time: string, instant: Date | null): boolean => {
      if (isEditing || !isMedication || isAsNeeded || !timezone || !dateStr || !timeStr || !time) return false;
      try {
        const api = extraDoseForApi({
          dateStr,
          timeStr,
          extraTimeStr: time,
          timezone,
          heldInstant,
          heldExtraInstant: instant,
        });
        return circleDosePassedToday(api.scheduledDate, api.scheduledTime, timezone);
      } catch {
        return false;
      }
    },
    [isEditing, isMedication, isAsNeeded, timezone, dateStr, timeStr, heldInstant]
  );
  /** "Today" in the circle's (recipient's) timezone — never the device's. */
  const recipientToday = timezone ? getDateInTimezone(timezone) : null;
  /**
   * The simple task form's "When?" day, on the RECIPIENT's calendar: the day the save sends
   * (`recipientStartDate`), matched against the recipient's today and tomorrow (string date arithmetic,
   * never an instant + 24h). Any other day lights "Other day", which then names it.
   */
  useEffect(() => {
    if (timeStr) setPickTimeOpen(true);
  }, [timeStr]);
  const showTaskTimeField = pickTimeOpen || timeStr !== '';
  /** The task form's pickers ring the RECIPIENT's today (its fields name recipient days). */
  const recipientPickerToday = defaultNewEventDate(timezone) || undefined;
  /**
   * The repeat end date on the RECIPIENT's calendar, for the task form: the save keeps the span counted on
   * the viewer's side (`eventDatesForApi`), so the recipient's end is their start plus that span, and a typed
   * one converts back by the same span. Identity whenever the two start days agree (no time, or near zones).
   */
  const recipientRepeatEnd =
    recurrenceEndDate && dateStr && recipientStartDate
      ? addDays(recipientStartDate, daysBetween(dateStr, recurrenceEndDate))
      : recurrenceEndDate;
  /** The repeat end (when the series repeats at all) falls before its start: refused at the "Repeats until" tile. */
  const repeatEndBeforeStart =
    recurrence !== 'none' &&
    recurrence !== 'as_needed' &&
    recurrenceEndDate !== '' &&
    dateStr !== '' &&
    recurrenceEndDate < dateStr;
  function chooseRecipientRepeatEnd(next: string): void {
    setRecurrenceEndDate(
      next && dateStr && recipientStartDate ? addDays(dateStr, daysBetween(recipientStartDate, next)) : next
    );
  }
  /**
   * The series ANCHOR: the ROOT's stored `scheduled_date` when editing (never
   * the tapped occurrence's — see `useSeriesRoot`); the form's own start date
   * when creating.
   */
  const seriesAnchorDate = isEditing ? (scheduleSource?.scheduled_date ?? null) : recipientStartDate;
  /**
   * A STARTED series keeps its start weekday: dropping it would leave the anchor
   * off its own pattern, which hides the whole series (`seriesStartMatchesOwnPattern`)
   * and silences its reminders (`recurrence_start_is_valid`). The backend
   * refuses it (`RECURRENCE_DAYS_EXCLUDE_START`); the form makes it impossible.
   */
  const seriesStarted =
    isEditing && !!seriesAnchorDate && !!recipientToday && seriesAnchorDate <= recipientToday;
  /** 1.4.6 H20 (owner decision 2): a medication whose first day has passed keeps its start day, read-only. */
  const startLocked = isEditing && isMedication && startDayLocked(seriesAnchorDate, recipientToday ?? '');
  // A STARTED MEDICATION (first day before the recipient's today) is free to leave its start weekday out: since H16
  // the server accepts it and every past read stays identical. Tasks, appointments and a medication that has not
  // started keep the lock (their path still refuses RECURRENCE_DAYS_EXCLUDE_START).
  const lockedDay = seriesStarted && seriesAnchorDate && !startLocked ? getDayOfWeek(seriesAnchorDate) : null;
  /** The effective selection — the locked weekday is always part of it. */
  const selectedDays = useMemo(
    () =>
      lockedDay == null ? recurrenceDays : cleanRecurrenceDays([...recurrenceDays, lockedDay]),
    [recurrenceDays, lockedDay]
  );
  /** Did the ROOT this form hydrated from carry a day set? (Clearing it needs `null`.) */
  const storedHadDays =
    isEditing &&
    scheduleSource?.recurrence_rule === 'weekly' &&
    cleanRecurrenceDays(scheduleSource.recurrence_days).length > 0;
  /**
   * The start date's weekday is not in the set: the series cannot start there,
   * so the save moves it forward to the next selected day (at most six days —
   * the backend create normalizer does exactly the same). Shown as "First time".
   * `null` when no move is needed, or with 7 days (saved as Daily).
   */
  const firstTimeShiftDays = useMemo(() => {
    if (recurrence !== 'days_of_week' || !recipientStartDate) return null;
    if (selectedDays.length === 0 || selectedDays.length === 7) return null;
    const next = nextDateOnWeekdays(recipientStartDate, selectedDays);
    if (!next || next === recipientStartDate) return null;
    return daysBetween(recipientStartDate, next);
  }, [recurrence, recipientStartDate, selectedDays]);
  // Displayed in the same frame as the form's Date field: the VIEWER's, except on the simple task
  // form, whose day tiles and date field name the RECIPIENT's day (the frame `recurrence_days` is in).
  const firstTimeBase = simpleKind === 'task' ? recipientStartDate : dateStr;
  const firstTimeLabel =
    firstTimeShiftDays !== null && firstTimeBase
      ? formatDateForDisplay(
          addDays(firstTimeBase, firstTimeShiftDays),
          { weekday: 'short', month: 'short', day: 'numeric' },
          language
        )
      : null;
  const lockedDayName = lockedDay == null ? '' : getWeekdayName(lockedDay, 'long', language);

  /** Choosing a Repeat option — "Days of the week" pre-selects if nothing is. */
  function chooseRecurrence(next: RecurrenceChoice): void {
    touchRecurrence();
    setRecurrence(next);
    if (next === 'as_needed') setExtraDoses([]);
    clearError('recurrence_rule', RECURRENCE_DAYS_ID);
    if (isMedication) completeStep('how_often');
    if (next === 'days_of_week' && recurrenceDays.length === 0) {
      // Existing days are kept; otherwise the start date's weekday (the
      // anchor's, for a started series — the one that cannot be removed).
      const start =
        lockedDay ?? (recipientStartDate ? getDayOfWeek(recipientStartDate) : null);
      if (start !== null) setRecurrenceDays([start]);
    }
  }

  function clearError(...fields: string[]): void {
    setErrors((prev) => {
      if (!fields.some((field) => field in prev)) return prev;
      const next = { ...prev };
      for (const field of fields) delete next[field];
      return next;
    });
  }

  /**
   * Picking a doctor whose address is on file FILLS AN EMPTY location (and says
   * so, under the field). A location the user already typed is never touched,
   * None / a doctor without an address leave it alone, and an address longer than
   * the field allows is skipped rather than cut mid-word. The user can edit the
   * filled text freely. (docs/plans/notes-by-doctor.md flow 3.)
   */
  function chooseDoctorLocation(provider: Provider | null): void {
    if (!provider || location.trim() !== '') return;
    // The doctor form's address is multi-line; the location is one line.
    const address = (provider.address ?? '').replace(/\s*\n+\s*/g, ', ').trim();
    if (!address || address.length > EVENT_FIELD_LIMITS.location) return;
    setLocation(address);
    setLocationFilledFrom(provider.name);
    clearError('location');
    // The simple form's More details opens on what it was filled with (mobile parity).
    if (simpleKind === 'appointment') setMoreOpen(true);
  }

  useEffect(() => {
    if (presetApplied.current || isEditing || !initialProviderId) return;
    const preset = presetProviders.providers.find((p) => p.id === initialProviderId);
    if (!preset) return;
    presetApplied.current = true;
    chooseDoctorLocation(preset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetProviders.providers, initialProviderId, isEditing]);

  /**
   * Map a Zod issue KEY NAME (emitted by `eventFormSchema`, never prose) to a
   * translated message. Same helper shape as VitalFormModal.messageFor —
   * unknown keys degrade to a generic localized line instead of leaking Zod's
   * English default ("String must contain at most 150 character(s)").
   */
  function messageFor(key: string): string {
    return t(`addEvent.validation.${key}`, {
      defaultValue: t('addEvent.validation.invalid'),
      max: VALIDATION_LIMITS[key],
    });
  }

  // Takes the RESOLVED recipient timezone as an argument rather than closing
  // over the nullable hook value: the save converts the viewer's wall clock
  // into the recipient's frame, so "which zone" is not optional here and the
  // gate belongs in the signature. `handleSubmit` is the only caller and it
  // refuses to run until the zone is known.
  function buildPayload(tz: string):
    | { ok: true; data: CreateEventRequest }
    | { ok: false; errors: FieldErrors } {
    const fieldErrors: FieldErrors = {};

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      fieldErrors[isMedication ? 'medication_name' : 'title'] = t(
        isMedication
          ? 'addEvent.validation.medicationRequired'
          : 'addEvent.validation.titleRequired'
      );
    }
    if (!dateStr && !isAsNeeded) {
      fieldErrors.scheduled_date = t('addEvent.validation.dateRequired');
    }
    if (isMedication && !timeStr && !isAsNeeded) {
      fieldErrors.scheduled_time = t('addEvent.validation.timeRequired');
    }
    // First run: "Pick a time" with no time picked is not a silent "Any time" save; a shift appointment always
    // needs a time (owner 2026-11-22). Neutral copy, not the medication sentence.
    if (firstRunNeedsTime || (windowMode && !isMedication && !timeStr)) {
      fieldErrors.scheduled_time = t('addEvent.validation.pickTime');
    }
    if (recurrence === 'days_of_week' && selectedDays.length === 0) {
      fieldErrors[RECURRENCE_DAYS_ID] = t('addEvent.daysOfWeek.noneSelected');
    }
    // An end before the start (owner 2026-11-10, build 11: said at the "Repeats until" tile, not by the server's
    // RECURRENCE_END_BEFORE_START after a round trip). Only refuses what the server refuses: both days are the
    // form's viewer-side pair, whose span the save keeps, so "end < start" here is "end < start" there.
    if (repeatEndBeforeStart) {
      fieldErrors.recurrence_end_date = t('shifts:validation.repeatEndBeforeStart');
    }
    if (!isMedication) {
      if (timeStr && !endTimeStr) {
        // PK21: an EDIT of a row stored without a duration saves with no end. The simple task's end is optional
        // (build 11, "No end"): it saves without one.
        if (!isEditingWithoutDuration && simpleKind !== 'task') {
          fieldErrors.endTime = t('addEvent.validation.endTimeRequired');
        }
      } else if (timeStr && endTimeStr) {
        // Same rule as mobile: an end at or before the start reads as the NEXT
        // day (a span past midnight), so this only trips on an unparseable value.
        if (spanMinutes(timeStr, endTimeStr) === null) {
          fieldErrors.endTime = t('addEvent.validation.endTimeAfterStart');
        }
      }
    }

    if (Object.keys(fieldErrors).length > 0) {
      return { ok: false, errors: fieldErrors };
    }

    // TZ-correct scheduling: the fields hold the VIEWER's wall clock, so the
    // save converts them into the CARE RECIPIENT's frame — and derives BOTH
    // dates together, because the backend compares them directly
    // (adherenceSchedule.ts: `if (current > recurrence_end_date) break`) and a
    // caller must not be able to derive one and forget the other.
    //
    // The end date is NOT a second instant conversion: its span is counted on
    // the viewer's side and ADDED to the recipient's start day, so "30 days"
    // means 30 doses even when the recipient's zone changes offset mid-series.
    // See utils/recipientEventDate for why that matters.
    const apiDates = eventDatesForApi({
      dateStr,
      timeStr: timeStr || null,
      recurrenceEndDateStr:
        recurrence !== 'none' && recurrenceEndDate ? recurrenceEndDate : null,
      timezone: tz,
      // The instant an edit opened with, or a chip set, while the fields still read it (fall-back hour).
      heldInstant,
      // The stored pair, verbatim, while the fields still read the instant the edit opened with (BC-2).
      heldStored,
    });
    let scheduled_date = apiDates.scheduledDate;
    const scheduled_time = apiDates.scheduledTime;
    // The start day of a started medication never changes from here (the field is read-only; this keeps the save
    // honest whatever the form held).
    if (isEditing && isMedication && scheduleSource?.scheduled_date && startDayLocked(scheduleSource.scheduled_date, getDateInTimezone(tz))) {
      scheduled_date = scheduleSource.scheduled_date.slice(0, 10);
    }

    let durationMinutes: number | undefined;
    if (!isMedication && timeStr && endTimeStr) {
      // Midnight-crossing spans count as mobile counts them (see spanMinutes).
      durationMinutes = spanMinutes(timeStr, endTimeStr) ?? undefined;
    }
    // THE STORED VALUES an emptied field is measured against (utils/editPatch):
    // content from `event` (the series root's content, see `withSeriesContent`),
    // the clock and length from the root the schedule hydrated from.
    const patchOpts = { isEditing };

    let recurrence_rule: string | undefined;
    // `undefined` = key omitted (the stored value stays); `null` = explicit
    // "no specific days", which CLEARS a stored set on PATCH.
    let recurrence_days: number[] | null | undefined;
    if (recurrence === 'cycle') {
      recurrence_rule = `cycle:${parseInt(daysOn, 10) || 7}:${parseInt(daysOff, 10) || 7}`;
    } else if (recurrence === 'days_of_week') {
      if (selectedDays.length === 7) {
        // Every day IS daily — same schedule, simpler label.
        recurrence_rule = 'daily';
      } else {
        recurrence_rule = 'weekly';
        recurrence_days = selectedDays;
        // The series cannot start on an unselected weekday: move the start to
        // the next selected day (the "First time" the form shows). A started
        // series never needs this — its start weekday is locked in the set.
        const next = nextDateOnWeekdays(scheduled_date, selectedDays);
        if (next) scheduled_date = next;
      }
    } else if (recurrence !== 'none') {
      recurrence_rule = recurrence;
    }
    // Leaving a days series (plain Weekly, Daily, …) must clear the stored set
    // explicitly — omitting the key would keep it. ONLY when the root we
    // hydrated from actually had one: an occurrence carries no `recurrence_days`
    // at all, so "we saw none" must never be written back as "there are none".
    if (recurrence_days === undefined && storedHadDays) {
      recurrence_days = null;
    }

    // A STORED rule the Repeat control cannot show (an imported `custom:14`
    // reads as "Once") must never be cleared by a save that did not touch the
    // Repeat control — that would end a series the user left alone (mobile hit
    // exactly this: recurrenceLabelParity.test.ts). Its keys are left out.
    const storedRule = isEditing ? (scheduleSource?.recurrence_rule ?? null) : null;
    const keepUnshownRule =
      !!storedRule &&
      recurrence === 'none' &&
      !recurrenceTouched.current &&
      parseRecurrence(storedRule, scheduleSource?.recurrence_days).choice === 'none';

    const data: CreateEventRequest = {
      event_type: eventType,
      title: trimmedTitle,
      // CLEARABLE ON EDIT (sweep 2026-11-08): an emptied field is `null`, an
      // unchanged one is left out, a create never sends null. See utils/editPatch.
      description: editPatch(event?.description, description, patchOpts),
      scheduled_date,
      // "Any time" on an edit of a timed task / appointment is `null`, and so is
      // its end (`duration_minutes`). A set time and length always TRAVEL (they
      // are derived together: the time with its date from one instant, the
      // length from the start/end pair), so they use `clearOnEdit`, not the
      // differ-only `editPatch`. A medication always has a time (refused above)
      // and no length, so it never clears either.
      scheduled_time: isMedication
        ? scheduled_time
        : clearOnEdit(scheduleSource?.scheduled_time, scheduled_time, patchOpts),
      duration_minutes: isMedication
        ? undefined
        : clearOnEdit(scheduleSource?.duration_minutes, durationMinutes, patchOpts),
      location: editPatch(event?.location, location, patchOpts),
      notifications_enabled: notificationsEnabled,
      // ALL FIVE, VERBATIM, ALWAYS. Neither the master toggle nor a missing
      // scheduled time rewrites them any more: the cron filters both
      // `notifications_enabled = true` and `scheduled_time IS NOT NULL`, so an
      // unsendable flag is inert — while overwriting one is permanent, because
      // `reminder_at_due` is NOT NULL DEFAULT TRUE and a stored `false` cannot be
      // told apart from a deliberate opt-out. See `reminderFlagsForSave`.
      ...reminderFlagsForSave(
        {
          reminder_at_due: reminderAtDue,
          reminder_24h: reminder24h,
          reminder_1h: reminder1h,
          reminder_30m: reminder30m,
          reminder_15m: reminder15m,
        },
        notificationsEnabled,
        remindersApply(eventType, timeStr)
      ),
      // "Once" on an edit is `recurrence_rule: null` (the series ends; the
      // server clears its days and end date and prunes the children), and a
      // cleared end date on an edit is `recurrence_end_date: null`. Omitting
      // them, as before, left the series running. Mobile's rule, ported
      // (utils/recurrenceForSave). The end date comes from `eventDatesForApi`,
      // never the raw field: it must share the start date's frame.
      ...(keepUnshownRule
        ? {}
        : recurrenceForSave(recurrence_rule, apiDates.recurrenceEndDate, { clearing: isEditing })),
    };
    if (recurrence_days !== undefined) data.recurrence_days = recurrence_days;

    // AS NEEDED: the SERVER pins the schedule (no time / repeat / end date /
    // reminders; "added on" = today in the recipient's zone), so none of those
    // are sent — and on an edit a null/echoed schedule field would only be
    // dropped or refused (AS_NEEDED_UNSCHEDULED). Only `as_needed` (create only:
    // it is locked afterwards) and the optional plain reason travel.
    if (isAsNeeded) {
      delete data.scheduled_time;
      delete data.recurrence_rule;
      delete data.recurrence_days;
      delete data.recurrence_end_date;
      delete data.duration_minutes;
      delete data.reminder_at_due;
      delete data.reminder_24h;
      delete data.reminder_1h;
      delete data.reminder_30m;
      delete data.reminder_15m;
      data.scheduled_date = getDateInTimezone(tz);
      const reason = asNeededReason.trim();
      if (isEditing) {
        // null CLEARS a stored reason on PATCH.
        data.as_needed_reason = reason ? reason : null;
      } else {
        data.as_needed = true;
        if (reason) data.as_needed_reason = reason;
      }
    }

    if (isMedication) {
      data.medication_name = trimmedTitle;
      data.medication_dosage = editPatch(event?.medication_dosage, dosage, patchOpts);
      // Only a PICKED drug carries its concept id (mobile: `if (selectedDrug?.rxcui)`).
      if (selectedDrug?.rxcui) data.rxcui = selectedDrug.rxcui;
      // Refill tracking + prescription details: mobile's keys and rules (utils/medicationDetailsForm).
      Object.assign(
        data,
        medicationDetailsPayload(medDetails, {
          isEditing,
          asNeeded: isAsNeeded || isAsNeededEdit,
          hydration: isEditing ? (medDetailsLoad === 'ready' ? medHydration : null) : null,
          doseTimeCount,
          recurrenceRule: data.recurrence_rule ?? null,
          recurrenceDays: data.recurrence_days ?? null,
        })
      );
    }
    // Always sent for assignable types, null included — updates are partial
    // patches server-side, so omitting the key left the old assignee in place
    // and made "Anyone" impossible to go back to.
    const assignedToValue = assignedToForSave(eventType, assignedTo);
    if (assignedToValue !== undefined) {
      data.assigned_to = assignedToValue;
    }

    // The doctor (notes by doctor), APPOINTMENTS ONLY — any other type is refused
    // PROVIDER_NOT_ALLOWED. An edit ALWAYS echoes the form's value: the stored
    // link when untouched (an unchanged id is never re-validated server side, so a
    // doctor removed since is kept), another id, or null = None, which clears it.
    // A create names a doctor only when one was picked. On an occurrence the server
    // writes the link to the series ROOT.
    if (eventType === 'appointment') {
      if (isEditing) data.provider_id = providerId;
      else if (providerId) data.provider_id = providerId;
    }

    // How this entry was added, on a CREATE only (the backend ignores it on an
    // edit). The web form is always typed: voice add and the label scan are
    // mobile-only. Mobile shows "Added by voice" from the same field.
    if (!isEditing) {
      data.entry_source = WEB_ENTRY_SOURCE;
    }

    // Final guard: validate against the shared web Zod schema (mirrors backend).
    const result = validateWithZod(
      eventFormSchema,
      data
    );
    if (!result.success) {
      // Zod emits KEY NAMES here — translate before they reach an `error=` prop.
      const mapped: FieldErrors = {};
      for (const [field, msg] of Object.entries(result.errors)) {
        mapped[field] = messageFor(msg);
      }
      return { ok: false, errors: mapped };
    }
    return { ok: true, data };
  }

  /**
   * The extra dose rows of a NEW medication ("+ Another dose"), one request per time: the
   * primary's payload with its OWN clock, no refill state of its own, and `refill_group_id` set to the
   * primary's id once that is known. Every row of one medication starts on the SAME circle-zone day, the
   * primary's: an extra is held as a viewer-frame clock with no day of its own, so `extraDoseForApi` finds the
   * viewer day whose instant falls on the primary's circle day (re-placing it on the primary's VIEWER day moved
   * a dose a whole circle day, BC-1). The repeat-end date is the primary's (same start day, same span). Same
   * helper the first-run wizard uses (mobile's `siblingDosePayload`).
   *
   * TWO STEPS, because an extra time is NEVER built without its link (owner decision 2026-12-02):
   * `extraDoseRows` is what the form holds (clock, day, repeat end; no primary id needed, so the warning
   * can name the times), and `linkSiblingRequests` turns those into requests once the primary's id is known.
   */
  function extraDoseRows(
    tz: string
  ): Array<{ scheduledTime: string; scheduledDate: string; recurrenceEndDate?: string }> {
    if (isEditing || !isMedication || isAsNeeded) return [];
    const repeatEnd = recurrence !== 'none' && recurrenceEndDate ? recurrenceEndDate : null;
    const primaryDates = eventDatesForApi({
      dateStr,
      timeStr: timeStr || null,
      recurrenceEndDateStr: repeatEnd,
      timezone: tz,
      heldInstant,
    });
    // One row per circle clock, never the primary's own (a payload-time guard: two rows at one time would be double
    // reminders and two doses to mark; the chips refuse a repeat, this keeps any other path from sending one).
    const seenClocks = new Set([primaryDates.scheduledTime ?? '']);
    return extraDoses
      .filter((d) => d.time !== '')
      .map(({ time, instant }) =>
        extraDoseForApi({
          dateStr,
          timeStr,
          extraTimeStr: time,
          timezone: tz,
          heldInstant,
          heldExtraInstant: instant,
        })
      )
      .filter((dose) => {
        if (seenClocks.has(dose.scheduledTime)) return false;
        seenClocks.add(dose.scheduledTime);
        return true;
      })
      .map((dose) => {
        // Window mode: each dose is dated by ITS OWN clock (an after-midnight dose of an overnight shift is the next day).
        let rowDate = windowMode ? windowDayForTime(windowMode, dose.scheduledTime) : dose.scheduledDate;
        if (recurrence === 'days_of_week' && selectedDays.length > 0 && selectedDays.length < 7) {
          rowDate = nextDateOnWeekdays(rowDate, selectedDays) ?? rowDate;
        }
        return {
          scheduledTime: dose.scheduledTime,
          scheduledDate: rowDate,
          recurrenceEndDate: primaryDates.recurrenceEndDate ?? undefined,
        };
      });
  }

  /** The extra rows as requests, each pointing at the primary. Pure: Retry reuses it after the form closed. */
  function linkSiblingRequests(
    primary: CreateEventRequest,
    rows: ReturnType<typeof extraDoseRows>,
    primaryId: string
  ): CreateEventRequest[] {
    return rows.map((row) =>
      saveIntentRef.current.stable(
        `dose:${row.scheduledTime}`,
        siblingDosePayload(primary, { ...row, refillGroupId: primaryId })
      )
    );
  }

  /**
   * THE PRIMARY SAVED BUT ITS ID NEVER CAME BACK: look the row up before any extra time is sent
   * (utils/recoverPrimaryDoseId: exactly one medication root created by this save that matches it on
   * name, dose and time). Never throws; `undefined` = it could not be named with certainty.
   */
  async function recoverPrimaryId(
    primary: CreateEventRequest,
    savedDate: string | null | undefined,
    saveStartedAtMs: number
  ): Promise<string | undefined> {
    const from = savedDate ?? primary.scheduled_date;
    if (!from) return undefined;
    try {
      const rows = await getEventsRequest(circleId, {
        ...primaryRecoveryWindow(from, addDays),
        event_type: 'medication',
      });
      return (
        pickRecoveredPrimaryId(rows, {
          name: primary.medication_name || primary.title || '',
          dosage: primary.medication_dosage,
          scheduledTime: primary.scheduled_time,
          savedAfterMs: saveStartedAtMs,
        }) ?? undefined
      );
    } catch {
      return undefined;
    }
  }

  /**
   * After the medication row saved: upload a newly picked photo (signed upload, then PATCH the storage
   * path — mobile's sequence), or delete a stored one the user removed. A failure never undoes the save;
   * it returns what failed, and the caller says so instead of the success toast.
   */
  async function savePhoto(eventId: string): Promise<'upload' | 'remove' | null> {
    if (photoFile) return runPhoto(eventId, photoFile, false);
    if (photoRemoved && isEditing) return runPhoto(eventId, null, true);
    return null;
  }

  /** One photo step (upload + PATCH the path, or delete). Closure-safe: Retry reuses it after the form closed. */
  async function runPhoto(
    eventId: string,
    file: File | null,
    remove: boolean
  ): Promise<'upload' | 'remove' | null> {
    if (file) {
      try {
        const { storagePath } = await uploadMedicationPhoto(circleId, eventId, file);
        await updateEventRequest(circleId, eventId, { medication_photo_url: storagePath });
        void queryClient.invalidateQueries({ queryKey: queryKeys.calendarEvents(circleId) });
        return null;
      } catch {
        return 'upload';
      }
    }
    if (remove) {
      try {
        await deleteMedicationPhoto(circleId, eventId);
        void queryClient.invalidateQueries({ queryKey: queryKeys.calendarEvents(circleId) });
        return null;
      } catch {
        return 'remove';
      }
    }
    return null;
  }

  /**
   * The medication saved but something after it did not (extra dose times and/or the photo): say so with
   * a Retry action (1.4.3 audit item 4). Retry re-sends ONLY what failed (the dose rows that already
   * saved are never created twice), from data held in this closure, so it works after the form closed.
   * Still failing: the warning comes back, with Retry again. Success: the normal success toast.
   */
  function showSaveWarning(
    eventType: CreateEventRequest['event_type'],
    failed: {
      siblings: CreateEventRequest[];
      photo: 'upload' | 'remove' | null;
      /**
       * Extra times that were NOT SENT because the primary row could not be named (its create answered
       * without an id and the lookup found no certain match). `link` looks again and, when it finds the
       * row, returns the linked requests; `null` = still unknown, so they stay unsent.
       */
      unlinked?: { times: string[]; link: () => Promise<CreateEventRequest[] | null> };
    },
    photoArgs: { eventId: string | undefined; file: File | null; remove: boolean }
  ): void {
    const missingTimes = [
      ...failed.siblings.map((x) => x.scheduled_time as string),
      ...(failed.unlinked?.times ?? []),
    ];
    const message =
      missingTimes.length > 0
        ? t('addEvent.alerts.someDoseTimesFailed', {
            count: missingTimes.length,
            times: missingTimes.join(', '),
          })
        : photoFailureMessage(failed.photo as 'upload' | 'remove');
    showToast(message, 'error', {
      label: t('common:writeRetry.retry'),
      onClick: () => {
        void (async () => {
          const stillFailed: CreateEventRequest[] = [];
          // Look for the primary again first. Found: its times join the ones to send. Not found: they
          // stay unsent (never created without the link) and the warning comes back.
          let stillUnlinked = failed.unlinked;
          let toSend = failed.siblings;
          if (failed.unlinked) {
            const linked = await failed.unlinked.link();
            if (linked) {
              toSend = [...failed.siblings, ...linked];
              stillUnlinked = undefined;
            }
          }
          for (const sibling of toSend) {
            try {
              await createEvent.mutateAsync(sibling);
            } catch {
              stillFailed.push(sibling);
            }
          }
          const photo =
            failed.photo && photoArgs.eventId
              ? await runPhoto(photoArgs.eventId, photoArgs.file, photoArgs.remove)
              : failed.photo;
          if (stillFailed.length > 0 || photo || stillUnlinked) {
            showSaveWarning(
              eventType,
              { siblings: stillFailed, photo, unlinked: stillUnlinked },
              photoArgs
            );
          } else {
            showToast(t(createdToastKey(eventType)), 'success');
          }
        })();
      },
    });
  }

  function photoFailureMessage(failure: 'upload' | 'remove'): string {
    return failure === 'upload'
      ? t('addEvent.alerts.photoUploadFailed')
      : t('addEvent.alerts.photoRemoveFailed');
  }

  // One save intent per form: an unchanged payload keeps its request object (so its Idempotency-Key)
  // across Save presses; any edit is a new object, hence a new key (lib/saveIntentKeys.ts).
  const saveIntentRef = useRef(createSaveIntentKeys());

  /** The bottle-detail changes this edit makes (what "All" may copy; never the repeat or end date). */
  function detailChangesFor(data: CreateEventRequest) {
    if (!isEditing || !event || event.event_type !== 'medication' || !scheduleSource) return null;
    return sharedDetailChanges(
      data,
      { ...scheduleSource, description: event.description ?? null },
      medDetailsLoad === 'ready' ? storedDetailsRef.current : null,
      photoFile ? 'upload' : photoRemoved ? 'remove' : null
    );
  }

  /**
   * The old prescription values behind the question's rows: the opened time's from the form's hydration, the others'
   * read one by one (the events list omits them). A time that cannot be read is left out of those rows' old values.
   */
  async function oldDetailsFor(question: LinkedEditQuestion): Promise<Record<string, TimeDetails | undefined>> {
    const out: Record<string, TimeDetails | undefined> = {
      [question.own.rootId]: storedDetailsRef.current ?? undefined,
    };
    const needed = question.changes.some((c) =>
      ['prescriber', 'pharmacy', 'pharmacyPhone', 'rxNumber'].includes(c.field)
    );
    if (!needed) return out;
    await Promise.all(
      question.others.map(async (other) => {
        try {
          out[other.rootId] = (await getMedicationFormDetails(circleId, other.rootId)).details;
        } catch {
          // Unknown: never shown as a value it may not have.
        }
      })
    );
    return out;
  }

  /** EDIT: asks first when the change could also apply to other linked times; otherwise saves as before. */
  /** The notice for a refusal from a request that has no hook (shared by the save's catch and the dry-run preview). */
  function showDirectRefusal(error: unknown) {
    if (isSubscriptionRequiredError(error)) {
      promptLapsed(circleId);
    } else if (isPermissionDeniedError(error)) {
      showToast(t('calendar:errors.permissionDenied'), 'error');
    } else {
      // Any other 4xx a retry cannot fix (the hooks name the known ones; these requests have no hook).
      showToast(t('calendar:errors.saveFailed'), 'error');
    }
    invalidateCircleAccessFlags(queryClient, circleId);
    void queryClient.invalidateQueries({ queryKey: queryKeys.calendarEvents(circleId) });
  }

  async function saveOrAsk(
    data: CreateEventRequest,
    withExtraDoses = false,
    redraws = 0,
    freshRoster?: readonly CalendarEvent[] | null
  ): Promise<void> {
    let roster = freshRoster ?? medicationRoster;
    const details = detailChangesFor(data);
    const timesPending = isEditing && data.event_type === 'medication' && hasPendingTimes(pendingTimes);
    // The roster could not be read (failed or paused): read it again; still unreadable and this save could reach
    // other linked times = ask (Try again / Only this time), never a silent "this time alone".
    if (isEditing && event && linkedRosterWanted && roster === null) {
      roster = await reloadMedicationRoster();
      if (roster === null && (linkedEditCouldShare(event, data, getDateInTimezone(timezone ?? 'America/New_York')) || details !== null)) {
        setLinkedUnchecked({ data, withExtraDoses });
        return;
      }
    }
    // Times are only added or discontinued against the medication as it is NOW (mobile): read it again at Save.
    let times: TimesSave | null = null;
    if (timesPending && event) {
      roster = (await reloadMedicationRoster()) ?? roster;
      const facts = timezone ? editTimesFacts(roster, event, getDateInTimezone(timezone)) : null;
      if (!facts) {
        showToast(t('linkedAction.rosterFailed'), 'error');
        return;
      }
      const plan = planTimes(facts, pendingTimes, data.scheduled_time?.slice(0, 5));
      if (!plan) {
        setTimesOpen(true);
        showToast(t('editMedication.capReached'), 'error');
        return;
      }
      times = { facts, plan };
    }
    // 1.4.6: times pending Discontinue are not asked about and never patched (they are being stopped).
    const question =
      isEditing && event
        ? linkedEditQuestion(roster, event, data, getDateInTimezone(timezone ?? 'America/New_York'), {
            exclude: pendingTimes.discontinue,
            details,
          })
        : null;
    if (question) {
      // 1.4.6 H20: a repeat or end-date change asks the SERVER what it would do first (dry run: nothing is
      // written) and the sheet shows its first day per time. The still-live pending stops are named too: the
      // request must name every live linked time.
      let firstDays: FirstDayGroup[] | null = null;
      let anchorDate: string | null = null;
      if (question.schedule) {
        const body = scheduleRequestBody(
          question.schedule,
          'link',
          [
            question.own.rootId,
            ...question.others.map((o) => o.rootId),
            ...(times?.plan.discontinue.map((r) => r.rootId) ?? []),
          ],
          true
        );
        try {
          const answer = await changeMedicationSchedule(circleId, question.own.rootId, body);
          anchorDate = answer.anchor_date;
          firstDays = firstDayGroups(
            answer,
            question.before.map((b) => ({ rootId: b.rootId, clock: b.time ? b.time.slice(0, 5) : null })),
            getDateInTimezone(timezone ?? 'America/New_York')
          );
        } catch (err) {
          // A 402/403 (view-only member, lapsed plan) is the same refusal a single-time save shows: the notice, no Retry.
          if (isNonRetryableRefusal(err) && isPermissionDeniedError(err)) {
            showDirectRefusal(err);
            return;
          }
          const failure = scheduleFailureOf(err);
          if (failure === 'link_changed' && redraws < 3) {
            // The times changed meanwhile: redraw from fresh data, nothing saved.
            const fresh = await reloadMedicationRoster();
            return saveOrAsk(data, withExtraDoses, redraws + 1, fresh);
          }
          showToast(
            failure === 'link_changed'
              ? t('linkedEdit.linkChanged')
              : failure === 'retry'
                ? t('linkedEdit.scheduleFailed')
                : t('linkedEdit.scheduleRefused'),
            'error',
            failure === 'retry'
              ? { label: t('common:writeRetry.retry'), onClick: () => void saveOrAsk(data, withExtraDoses) }
              : undefined
          );
          return;
        }
      }
      setLinkedAsk({ data, question, details: await oldDetailsFor(question), times, firstDays, anchorDate });
      return;
    }
    await persist(data, withExtraDoses, null, times);
  }

  // ── 1.4.6: the times steps of an edit (discontinue before the edit; reactivate / create after it) ──
  /** The medication's times as read at Save, and what this save sends for them. */
  interface TimesSave {
    facts: EditTimesFacts;
    plan: TimesPlan;
  }
  interface TimesContext {
    groupId: string;
    /** Active times as the steps go through: an add never takes it past the cap. */
    active: number;
    /** Reactivations already counted in `active` (a Retry resends their write). */
    counted: Set<string>;
    /** What a new or re-added time copies from the form. */
    base: Parameters<typeof newTimePayload>[0];
    startDate: string;
    timesBefore: number;
    /** The recipient's today (a re-added time whose end has passed takes the opened time's end). */
    today: string;
    /** The reminders and details this save changed: a time added back (its own row) takes them too. */
    changedForBack: Partial<CreateEventRequest>;
    /** A newly picked photo: every added time gets its own copy. */
    photo: File | null;
  }

  /** The reminder and detail fields this save changed against the opened time (never the repeat or end date). */
  function changedForBack(data: CreateEventRequest): Partial<CreateEventRequest> {
    const out: Record<string, unknown> = { ...(detailChangesFor(data)?.patch ?? {}) };
    for (const field of LINKED_REMINDER_FIELDS) {
      const next = data[field];
      const before = scheduleSource?.[field];
      if (typeof next === 'boolean' && typeof before === 'boolean' && next !== before) out[field] = next;
    }
    return out as Partial<CreateEventRequest>;
  }

  /** What the form will save, as a new time's create body copies it. */
  function newTimeContext(
    data: CreateEventRequest,
    { facts, plan }: TimesSave,
    /** Under an "Only" answer with a repeat change: the server's anchor day for the new repeat. */
    serverStartDay: string | null = null
  ): TimesContext | null {
    if (!timezone) return null;
    const today = getDateInTimezone(timezone);
    const rule = data.recurrence_rule === undefined ? (scheduleSource?.recurrence_rule ?? null) : data.recurrence_rule;
    const days =
      rule === 'weekly'
        ? data.recurrence_days === undefined
          ? (scheduleSource?.recurrence_days ?? null)
          : data.recurrence_days
        : null;
    const end =
      data.recurrence_end_date === undefined ? (scheduleSource?.recurrence_end_date ?? null) : data.recurrence_end_date;
    const startDate =
      serverStartDay ??
      newTimeStartDate({
        startDate: data.scheduled_date ?? scheduleSource?.scheduled_date ?? recipientStartDate ?? today,
        anchorDate: scheduleAnchorFor(scheduleSource),
        rule,
        days,
        endDate: rule ? end : null,
        today,
      });
    return {
      groupId: facts.groupId,
      active: plan.timesBefore,
      counted: new Set<string>(),
      changedForBack: changedForBack(data),
      photo: photoFile,
      startDate,
      timesBefore: plan.timesBefore,
      today,
      base: {
        title: data.title,
        medication_name: data.medication_name ?? data.title,
        // Blank text fields are left out by `newTimePayload` (a create never sends an empty detail).
        // The FORM's dose (a time added with a dose change takes the new dose, shown on its row before Save).
        medication_dosage: dosage.trim(),
        ...(selectedDrug?.rxcui ? { rxcui: selectedDrug.rxcui } : {}),
        recurrence_rule: rule ?? undefined,
        recurrence_days: days && days.length > 0 ? days : undefined,
        recurrence_end_date: rule && end ? end : undefined,
        notifications_enabled: data.notifications_enabled,
        reminder_at_due: data.reminder_at_due,
        reminder_24h: data.reminder_24h,
        reminder_1h: data.reminder_1h,
        reminder_30m: data.reminder_30m,
        reminder_15m: data.reminder_15m,
        description: description.trim(),
        prescriber_name: medDetails.prescriberName.trim(),
        pharmacy_name: medDetails.pharmacyName.trim(),
        pharmacy_phone: medDetails.pharmacyPhone.trim(),
        rx_number: medDetails.rxNumber.trim(),
        entry_source: WEB_ENTRY_SOURCE,
      },
    };
  }

  /** The legacy `pills_per_day` on the link's main row follows the number of times (best effort: display only). */
  async function refreshPillsPerDay(ctx: TimesContext, count: number): Promise<void> {
    try {
      const { details } = await getMedicationFormDetails(circleId, ctx.groupId);
      const perDose = details.pills_per_dose ?? null;
      if (!details.track_refills || !perDose || perDose <= 0) return;
      const owner = medicationRoster?.find((e) => e.id === ctx.groupId) ?? null;
      const rule = owner?.recurrence_rule ?? ctx.base.recurrence_rule ?? null;
      const perDay = pillsPerDayForStorage({
        pillsPerDose: perDose,
        doseTimeCount: Math.max(1, count),
        recurrenceRule: rule,
        recurrenceDays: rule === 'weekly' ? (owner?.recurrence_days ?? null) : null,
      });
      if (perDay !== undefined && perDay !== details.pills_per_day) {
        await updateEventRequest(circleId, ctx.groupId, { pills_per_day: perDay });
      }
    } catch {
      // Display only: the server reads the live count; never a failure the customer has to act on.
    }
  }

  /** Counts only (never a time or a name). Mobile sends the same events. */
  function reportTimes(pass: { discontinued: number; added: number; reactivated?: number }, ctx: TimesContext): void {
    if (pass.discontinued === 0 && pass.added === 0) return;
    const after = ctx.timesBefore - pass.discontinued + pass.added;
    for (let i = 0; i < pass.discontinued; i += 1) {
      Analytics.medicationTimeDiscontinued({ source: 'edit', timesAfter: after });
    }
    const reactivated = pass.reactivated ?? 0;
    for (let i = 0; i < pass.added; i += 1) {
      Analytics.medicationTimeAdded({ source: 'edit', timesAfter: after, reactivated: i < reactivated });
    }
  }

  /** The times this save adds, as the question lists them: they take the new values with either answer. */
  function newTimeLines(
    data: CreateEventRequest,
    question: LinkedEditQuestion,
    rows: ChangeRowContext,
    times: TimesSave | null
  ): NewTimeLine[] {
    if (!times) return [];
    const { plan } = times;
    const ctx = newTimeContext(data, times);
    if (!ctx) return [];
    // What THIS save changed against the opened time: only that is named.
    const changed = new Set(question.changes.map((c) => c.field));
    const newPhoto = !!photoFile;
    const line = (clock: string, rule: string | null, days: number[] | null, end: string | null | undefined) => ({
      clock,
      time: clockText(clock),
      detail: [
        repeatLabel({ recurrence_rule: rule, recurrence_days: days }, rows),
        (ctx.base.medication_dosage ?? '').trim(),
        end ? t('editMedication.whenUntil', { date: longDate(end, rows.locale) }) : '',
        changed.has('pharmacy') ? (ctx.base.pharmacy_name ?? '') : '',
        changed.has('instructions') && ctx.base.description ? t('linkedEdit.newInstructions') : '',
        newPhoto ? t('linkedEdit.newPhoto') : '',
      ]
        .filter(Boolean)
        .join(' · '),
    });
    const rule = ctx.base.recurrence_rule ?? null;
    const days = ctx.base.recurrence_days ?? null;
    const formEnd = ctx.base.recurrence_end_date ?? null;
    const created = plan.create.map((clock) => line(clock, rule, days, formEnd));
    // A time added back keeps its own row and repeat (only a passed end moves, `reactivatedEndDate`).
    const back = plan.reactivate.map((row) => {
      const stored = medicationRoster?.find((e) => e.id === row.rootId);
      const kept = reactivatedEndDate(row, formEnd, ctx.today);
      return line(
        row.clock,
        stored ? (stored.recurrence_rule ?? null) : rule,
        stored ? (stored.recurrence_days ?? null) : days,
        kept !== undefined ? kept : row.endDate
      );
    });
    return [...created, ...back].sort((a, b) => (a.clock < b.clock ? -1 : 1));
  }

  /** Title aside: who is linked, what changes, and the one short line. */
  function linkedQuestionBody({ data, question, details, times, firstDays }: NonNullable<typeof linkedAsk>): ReactElement {
    const clock = (x: { time: string | null; name: string }) =>
      x.time ? formatDoseClock(x.time, hourCycle) : x.name;
    const rows: ChangeRowContext = {
      t: t as unknown as ChangeRowContext['t'],
      clock,
      locale: language,
      details,
    };
    const only = { time: noBreakTime(clock(question.own)) };
    // Repeat, end date and the other opened-time-only changes: listed under the opened time's name.
    const openedOnly = openedOnlyRows(
      question,
      data,
      {
        ...storedPillsRef.current,
        scheduled_date: scheduleSource?.scheduled_date,
        recurrence_rule: scheduleSource?.recurrence_rule,
        recurrence_days: scheduleSource?.recurrence_days,
        recurrence_end_date: scheduleSource?.recurrence_end_date,
      },
      rows,
      !question.schedule
    );
    const startsRow = firstDayRow(question.schedule?.repeatChanged ? firstDays : null, rows);
    // v5 (owner 2026-12-06): the new time is a row of the TIMELINE, so the opened-only "Time" row leaves the list.
    const newOwnTime = linkedNewOwnTime(question.own.time, data);
    const onlyLine = linkedOnlyLine(
      t,
      newOwnTime !== null,
      only.time,
      openedOnly.some((r) => r.field === 'repeat' || r.field === 'ends')
    );
    return (
      <div className="flex flex-col gap-3" data-testid="linked-edit-question">
        <LinkedChangeList
          rows={[...linkedChangeRows(question, rows), ...openedOnly.filter((r) => r.field !== 'time'), ...(startsRow ? [startsRow] : [])]}
          photo={
            question.photo
              ? { from: storedPhotoUrl, to: question.photo === 'upload' ? photoObjectUrl : null }
              : null
          }
          added={newTimeLines(data, question, rows, times)}
          discontinued={stoppingOthers.map((o) => ({ time: clockText(o.clock) }))}
        />
        <LinkedTimeline items={linkedTimeline(question, (x) => noBreakTime(clock(x)), newOwnTime)} />
        {onlyLine ? (
          <p className="m-0 text-sm text-ink" data-testid="linked-edit-only">
            {onlyLine}
          </p>
        ) : null}
      </div>
    );
  }

  /** Marks a rejection of a request sent WITHOUT a mutation hook: no hook toasted it, the save's catch must. */
  function markDirect<T>(request: Promise<T>): Promise<T> {
    return request.catch((err: unknown) => {
      if (err !== null && typeof err === 'object') directRefusals.current.add(err);
      throw err;
    });
  }

  async function persist(
    built: CreateEventRequest,
    withExtraDoses = false,
    linked: LinkedEditQuestion | null = null,
    times: TimesSave | null = null,
    /** An "Only" answer (with the server's anchor day for the new repeat); null = no question was asked. */
    only: { anchorDate: string | null } | null = null
  ): Promise<void> {
    const data = saveIntentRef.current.stable(isEditing ? `edit:${targetEventId}` : 'primary', built);
    let savedInfo: SavedMedicationInfo | undefined;
    let windowItemId: string | null = null;
    try {
      if (isEditing && targetEventId) {
        // 1.4.6 H20 ORDER ON SAVE (docs/prep-146/medication-history-build.md S8; utils/medicationEditSave.ts):
        // reactivate, discontinue, add times, schedule (repeat + end date, ONE request), then name / dose /
        // details, then the photo of added times. A failed step stops the order (Retry resumes at that step).
        const timesPlan = times?.plan ?? null;
        const root = scheduleSource as CalendarEvent | null | undefined;
        // "Repeat: Once" on a started time that has other linked times (a question was asked) ends the repeat from
        // today through the same schedule request as every other repeat change.
        const schedule =
          root && data.event_type === 'medication'
            ? scheduleChangeOf(root, data, linked || only ? { endToday: endTodayFor(event, getDateInTimezone(timezone ?? 'America/New_York')) } : {})
            : null;
        const timesCtx = times ? newTimeContext(data, times, schedule?.repeatChanged && only ? only.anchorDate : null) : null;
        const useSteps = data.event_type === 'medication' && (!!timesPlan || !!linked || !!schedule);
        let photoFailure: 'upload' | 'remove' | null = null;
        if (!useSteps) {
          await updateEvent.mutateAsync({ eventId: targetEventId, data });
          photoFailure = data.event_type === 'medication' ? await savePhoto(targetEventId) : null;
        } else {
          // No PATCH carries the repeat, the days or the end date when the schedule request is used.
          const patchBody = schedule ? saveIntentRef.current.stable(`edit-body:${targetEventId}`, withoutScheduleFields(data)) : data;
          // A single-time medication (no question) that gets added or brought-back times: ONE "link" request naming
          // the opened time and the new ones, so the server lines them up. An "Only" answer names the opened time alone.
          const addsTimes = (timesPlan?.create.length ?? 0) + (timesPlan?.reactivate.length ?? 0) > 0;
          const scope = linked || (!only && addsTimes) ? ('link' as const) : ('only' as const);
          const hasPhoto = !!photoFile || (!!storedPhotoUrl && !photoRemoved);
          const result = await runEditSave(
            {
              circleId,
              openedRootId: targetEventId,
              reactivate: (timesPlan?.reactivate ?? []).map((row) => {
                const base = timesCtx?.base;
                const name = base?.medication_name ?? base?.title ?? '';
                const dose = base?.medication_dosage ?? '';
                // A passed end moves only when no schedule request lines the times up (it owns the end date).
                const end = schedule || !timesCtx ? undefined : reactivatedEndDate(row, base?.recurrence_end_date, timesCtx.today);
                const patch: Record<string, unknown> = {
                  ...(row.dose !== dose.trim() || row.name !== name
                    ? { title: base?.title, medication_name: name, medication_dosage: dose.trim() ? dose : null }
                    : {}),
                  ...(end !== undefined ? { recurrence_end_date: end } : {}),
                  ...(timesCtx?.changedForBack ?? {}),
                };
                return { rootId: row.rootId, clock: row.clock, patch: Object.keys(patch).length > 0 ? patch : null };
              }),
              discontinue: (timesPlan?.discontinue ?? []).map((row) => ({ rootId: row.rootId, clock: row.clock })),
              create: timesPlan?.create ?? [],
              schedule: schedule ? { change: schedule, scope, stayingIds: linked ? linked.others.map((o) => o.rootId) : [] } : null,
              others: linked
                ? linked.others.map((o) => ({
                    rootId: o.rootId,
                    clock: o.time ? o.time.slice(0, 5) : null,
                    patch: Object.keys(linked.patch).length > 0 ? (linked.patch as Record<string, unknown>) : null,
                    photo: linked.photo ?? null,
                  }))
                : [],
              addedPhoto: hasPhoto,
              photoChanged: !!photoFile,
            },
            {
              setStatus: async (rootId, discontinued) => {
                await markDirect(setMedicationStatus(circleId, rootId, discontinued, 'series'));
              },
              createTime: async (clock) => {
                if (!timesCtx) throw new Error('no times context');
                const body = saveIntentRef.current.stable(
                  `time:${clock}`,
                  newTimePayload(timesCtx.base, clock, timesCtx.startDate, timesCtx.groupId)
                );
                return createEvent.mutateAsync(body);
              },
              findLiveTime: async (clock) =>
                liveTimeInLink(await reloadMedicationRoster(), times?.facts.groupId ?? '', clock),
              patchEvent: (rootId, patch) =>
                markDirect(
                  updateEventRequest(circleId, rootId, saveIntentRef.current.stable(`patch:${rootId}`, patch) as never)
                ),
              patchOpened: () => updateEvent.mutateAsync({ eventId: targetEventId, data: patchBody }),
              schedule: (body) => markDirect(changeMedicationSchedule(circleId, targetEventId, body)),
              uploadPhoto: async (rootId) => {
                if (await runPhoto(rootId, photoFile, false)) throw new Error('photo');
              },
              removePhoto: async (rootId) => {
                if (await runPhoto(rootId, null, true)) throw new Error('photo');
              },
              photoToAdded: async (rootId) => {
                let file = photoFile;
                if (!file && storedPhotoUrl) {
                  // The stored photo lives in the opened time's own folder: each added time gets its OWN copy.
                  const blob = await (await fetch(storedPhotoUrl)).blob();
                  file = new File([blob], 'medication-photo', { type: blob.type || 'image/jpeg' });
                }
                if (!file) return;
                if (await runPhoto(rootId, file, false)) throw new Error('photo');
              },
            },
            {
              onFail: (step: EditSaveStepId, items: string[], cause: unknown) => {
                // A refusal Retry can never fix (any 4xx business or permission answer: lapsed subscription, read-only, ...): hand it to
                // the catch below instead of a Retry toast. Network, 5xx and timeouts keep the Retry toast.
                // The schedule step keeps its own Retry for its coded failures (SCHEDULE_CHANGES_OFF ...), but never for a 402/403.
                if (isNonRetryableRefusal(cause) && (step !== 'schedule' || isPermissionDeniedError(cause))) {
                  // Earlier steps may already have gone through: refresh the list. The form stays for a later Save.
                  void queryClient.invalidateQueries({ queryKey: queryKeys.calendarEvents(circleId) });
                  throw cause;
                }
                if (step === 'reactivate' || step === 'discontinue' || step === 'create') {
                  Analytics.medicationTimeSaveFailed({
                    failed: items.length,
                    total:
                      (timesPlan?.discontinue.length ?? 0) +
                      (timesPlan?.reactivate.length ?? 0) +
                      (timesPlan?.create.length ?? 0),
                  });
                } else if (step === 'details' && linked) {
                  Analytics.medicationLinkedEditFailed({ failed: items.length, total: linked.others.length + 1 });
                }
                const failedTimes = items
                  .filter((x) => x !== targetEventId)
                  .map((x) => (/^\d{2}:\d{2}/.test(x) ? formatDoseClock(x, hourCycle) : x))
                  .join(', ');
                const message =
                  step === 'schedule'
                    ? t('linkedEdit.scheduleFailed')
                    : step === 'create'
                      ? t('addEvent.alerts.someDoseTimesFailed', { count: items.length, times: failedTimes })
                      : step === 'reactivate' || step === 'discontinue'
                        ? t('linkedAction.someFailed', { times: failedTimes })
                        : t('linkedEdit.someFailed', { times: failedTimes });
                return new Promise<boolean>((resolve) => {
                  let settled = false;
                  const settle = (retry: boolean) => {
                    if (settled) return;
                    settled = true;
                    resolve(retry);
                  };
                  showToast(message, 'error', {
                    label: t('common:writeRetry.retry'),
                    onClick: () => settle(true),
                    onClose: () => settle(false),
                  });
                });
              },
            }
          );
          reportTimes(
            { discontinued: result.discontinued, added: result.added, reactivated: result.reactivated },
            timesCtx ?? ({ timesBefore: 0 } as TimesContext)
          );
          void queryClient.invalidateQueries({ queryKey: queryKeys.calendarEvents(circleId) });
          if (schedule && result.answer) {
            Analytics.medicationScheduleChanged(
              scheduleChangedEvent({ scope, change: schedule, answer: result.answer, timesAdded: result.added })
            );
          }
          if (!result.completed) setPendingTimes(NO_PENDING_TIMES);
          if (result.scheduleFailure === 'link_changed') {
            // The linked times changed meanwhile: nothing of the repeat was saved. Fresh roster, the form stays;
            // the next Save draws the sheet from the fresh data.
            await reloadMedicationRoster();
            showToast(t('linkedEdit.linkChanged'), 'error');
            return;
          }
          if (!result.completed) {
            if (result.scheduleFailure === 'not_recurring' || result.scheduleFailure === 'invalid') {
              showToast(t('linkedEdit.scheduleRefused'), 'error');
            }
            return;
          }
          photoFailure = await savePhoto(targetEventId);
          if (timesPlan && timesCtx) {
            const after = timesCtx.timesBefore - result.discontinued + result.added;
            if (after !== timesCtx.timesBefore) await refreshPillsPerDay(timesCtx, after);
          }
        }
        // Notes by doctor: counted once the save succeeded, enums only (never
        // the doctor). Moving to another doctor is a (re)link; None is an unlink.
        if (data.event_type === 'appointment' && data.provider_id !== storedProviderId) {
          if (data.provider_id) Analytics.providerLinked({ source: 'edit' });
          else if (storedProviderId) Analytics.providerUnlinked();
        }
        if (photoFailure) showToast(photoFailureMessage(photoFailure), 'error');
        else showToast(t(isRecurringEdit ? 'addEvent.updatedSeries' : 'addEvent.updated'), 'success');
      } else {
        // Taken before the primary create is sent: `recoverPrimaryId` only trusts a row created after it.
        const saveStartedAtMs = Date.now();
        const created = await createEvent.mutateAsync(data);
        // "Add to this shift" (1.4.3): ONE count per saved item, after the write went through (enum only).
        if (windowMode && (data.event_type === 'medication' || data.event_type === 'appointment')) {
          Analytics.shiftItemAdded({ type: data.event_type, shiftRepeating: windowMode.repeating });
          windowItemId = created?.id ?? null;
        }
        if (data.event_type === 'appointment' && data.provider_id) {
          Analytics.providerLinked({ source: 'add' });
        }
        // OLD-BACKEND GUARD. A backend that predates as-needed strips the
        // unknown `as_needed` key and answers 200 with an ordinary one-time
        // medication — a silent wrong record. Undo it and say so.
        if (data.as_needed === true && created && created.as_needed !== true) {
          Analytics.entryValidationBlocked('as_needed_unsupported', eventType);
          try {
            await deleteEventRequest(circleId, created.id);
          } catch {
            // Best effort: the explanation below still holds.
          }
          void queryClient.invalidateQueries({ queryKey: queryKeys.calendarEvents(circleId) });
          showToast(t('addEvent.asNeeded.updateOldBackend'), 'error');
          return;
        }
        if (data.as_needed === true) {
          Analytics.asNeededMedicationCreated({
            source: 'form',
            has_reason: !!data.as_needed_reason,
          });
        }
        // A medication row was persisted (create only; never the name or dose).
        if (data.event_type === 'medication') {
          Analytics.medicationCreated(
            circleId,
            !!data.recurrence_rule && !data.as_needed,
            firstRun ? 'wizard' : 'form',
            startsNextDose
          );
          // How the NAME was chosen (onboarding 1.3.1): enum only, never the name.
          Analytics.medNameSuggestionOutcome(
            selectedDrug?.rxcui ? 'suggestion' : usedAsTypedRef.current ? 'as_typed' : 'typed'
          );
        }
        // The photo goes onto the PRIMARY row once it exists (mobile: before the extra doses).
        const photoFailure =
          data.event_type === 'medication' && created?.id ? await savePhoto(created.id) : null;
        // The extra dose rows, after the primary (the wizard's and mobile's sequence). A miss is
        // NOT a success: the caregiver is told which times are missing.
        const failedDoseTimes: string[] = [];
        const failedSiblings: CreateEventRequest[] = [];
        const savedDoses: SavedMedicationInfo['doses'] = [];
        if (data.event_type === 'medication' && data.scheduled_date && data.scheduled_time) {
          savedDoses.push({
            scheduledDate: data.scheduled_date,
            scheduledTime: data.scheduled_time,
          });
        }
        // AN EXTRA TIME IS NEVER SAVED WITHOUT ITS LINK (owner decision 2026-12-02). The pointer at the
        // primary row is what makes the times ONE medication. When the primary create answered with no
        // id, the row is looked up; found, the extra times are linked to it; not found, NOTHING is sent
        // and the partial-save warning below is raised, whose Retry looks again.
        let unlinked: { times: string[]; link: () => Promise<CreateEventRequest[] | null> } | undefined;
        const extraRows =
          withExtraDoses && data.event_type === 'medication' && timezone ? extraDoseRows(timezone) : [];
        if (extraRows.length > 0) {
          let primaryId: string | undefined = created?.id || undefined;
          if (!primaryId) {
            primaryId = await recoverPrimaryId(data, created?.scheduled_date, saveStartedAtMs);
            Analytics.medicationLinkRecovery({ recovered: !!primaryId });
          }
          if (!primaryId) {
            failedDoseTimes.push(...extraRows.map((row) => row.scheduledTime));
            unlinked = {
              times: extraRows.map((row) => row.scheduledTime),
              link: async () => {
                const found = await recoverPrimaryId(data, created?.scheduled_date, saveStartedAtMs);
                Analytics.medicationLinkRecovery({ recovered: !!found });
                return found ? linkSiblingRequests(data, extraRows, found) : null;
              },
            };
          }
          for (const sibling of primaryId ? linkSiblingRequests(data, extraRows, primaryId) : []) {
            try {
              await createEvent.mutateAsync(sibling);
              savedDoses.push({
                scheduledDate: sibling.scheduled_date as string,
                scheduledTime: sibling.scheduled_time as string,
              });
            } catch {
              failedDoseTimes.push(sibling.scheduled_time as string);
              failedSiblings.push(sibling);
            }
          }
        }
        // WHAT SAVED, for whoever follows up (first-run payoff / Today's Mark it note). A
        // scheduled medication only: as-needed has no dose to mark and no start to roll.
        if (data.event_type === 'medication' && !data.as_needed && timezone && savedDoses.length > 0) {
          savedInfo = {
            eventId: created?.id ?? null,
            name: data.title,
            dosage: data.medication_dosage ?? '',
            doses: savedDoses,
            timezone,
            recurrenceRule: data.recurrence_rule ?? null,
            recurrenceDays: data.recurrence_days ?? null,
            startsNextDose,
            startDate: created?.scheduled_date ?? null,
            today: getDateInTimezone(timezone),
          };
          // First run v2 (1.4.3): All set has no Mark it line (the payoff that held it is gone), so the
          // first-run save writes the same note and Today offers "Already given today? Mark it".
          // A first-run circle was created a moment ago, so it has no medication by definition (its
          // presence query may not be cached yet: Today is still loading under the wizard).
          if (
            (firstRunMode || circleHadNoMedication(circleId, savedInfo.today)) &&
            savedInfo.eventId &&
            markItEligible(savedInfo)
          ) {
            // The add-menu path (43 of 58 first meds): Today shows the "Tomorrow" row with
            // the Mark it line for the rest of the recipient's day.
            writeFirstMedNote(circleId, {
              eventId: savedInfo.eventId,
              name: savedInfo.name,
              dosage: savedInfo.dosage,
              time: toWireTime(savedInfo.doses[0].scheduledTime),
              day: savedInfo.today,
              startDate: savedInfo.startDate ?? savedInfo.today,
              marked: false,
            });
          }
        }
        // The first-run funnel's save event: enums, booleans and a count (never the name). First run v2:
        // every type, with which tab, whether the opening time was kept, and whether it has a time.
        if (firstRunMode) {
          const savedClock = data.scheduled_time ? data.scheduled_time.slice(0, 5) : null;
          const isMed = data.event_type === 'medication';
          Analytics.firstRunMedicationSaved({
            circleId,
            preset: isMed ? (litChip ?? 'other') : 'other',
            recurrence: isMed
              ? recurrence === 'days_of_week' || recurrence === 'as_needed'
                ? recurrence
                : 'daily'
              : recurrence === 'none' ||
                  recurrence === 'weekly' ||
                  recurrence === 'every_other_day' ||
                  recurrence === 'days_of_week'
                ? recurrence
                : recurrence === 'daily'
                  ? 'daily'
                  : 'none',
            dosageFilled: isMed && dosage.trim().length > 0,
            doseCount: isMed ? Math.max(1, savedDoses.length) : 1,
            firstItemType: eventType,
            // Owner 2026-11-22: first run never preselects a time, so there is no default to keep. Always
            // false, kept so the event's shape stays stable for the funnel (mobile sends the same).
            timeDefaultKept: false,
            hasTime: savedClock !== null,
          });
          if (timezone) {
            onFirstRunItemSaved?.({
              type: eventType,
              title: data.title,
              recipientTime: savedClock,
              scheduledDate: data.scheduled_date ?? null,
              timezone,
              medication: savedInfo,
            });
          }
        }
        if (failedDoseTimes.length > 0 || photoFailure) {
          if (failedDoseTimes.length > 0) {
            Analytics.entrySaveFailed(circleId, eventType, 'additional_dose_create_failed');
          }
          showSaveWarning(
            eventType,
            { siblings: failedSiblings, photo: photoFailure, unlinked },
            { eventId: created?.id, file: photoFile, remove: !photoFile && photoRemoved && isEditing }
          );
        } else {
          showToast(t(createdToastKey(eventType)), 'success');
        }
      }
      savedRef.current = true;
      leaveGuard.disarm();
      onSaved?.(savedInfo);
      if (windowMode && onShiftItemSaved && windowItemId && (eventType === 'medication' || eventType === 'appointment')) {
        onShiftItemSaved({ type: eventType, id: windowItemId });
      } else {
        onClose();
      }
    } catch (error) {
      // The mutation hooks surface their own permission/subscription/save toasts. A refusal from a request that
      // has no hook (the stepped save's status / schedule / link PATCH) gets the same notice here.
      if (error !== null && typeof error === 'object' && directRefusals.current.has(error)) {
        showDirectRefusal(error);
      }
      // A REAL failure (the API refused or was unreachable): `error_code` is
      // the closed-set classifier, never a message.
      const httpStatus = apiErrorStatus(error);
      Analytics.entrySaveFailed(circleId, eventType, 'api_error', {
        errorCode: classifyFailureCode(error),
        ...(httpStatus !== undefined ? { httpStatus } : {}),
      });
      if (firstRunMode) firstRunFunnel.failed('first_item', firstRunFailReason(error));
    }
  }

  /**
   * The simple forms keep optional fields in collapsed rows. A refused save that
   * errored one of them opens its row so the message (and focus) can be seen.
   * Returns true when something was opened.
   */
  function revealErrorFields(fieldErrors: FieldErrors): boolean {
    let revealed = false;
    if (simpleKind === 'medication') {
      // The repeat end is the "Repeats until" tile in When? now (owner 2026-11-10), not in More details.
      const hidden = ['description', 'alert_days_before'];
      if (hidden.some((k) => fieldErrors[k]) && !moreOpen) {
        setMoreOpen(true);
        revealed = true;
      }
      // 1.4.6: on an edit, an error opens its folded row (When? / What time?).
      if (foldedEdit) {
        const whenKeys = ['scheduled_date', 'recurrence_end_date', 'recurrence_rule', RECURRENCE_DAYS_ID];
        if (whenKeys.some((k) => fieldErrors[k]) && !whenOpen) {
          setWhenOpen(true);
          revealed = true;
        }
        if (fieldErrors.scheduled_time && !timesOpen) {
          setTimesOpen(true);
          revealed = true;
        }
      }
    } else if (simpleKind === 'task') {
      const hidden = ['description', 'endTime', 'recurrence_rule'];
      if (hidden.some((k) => fieldErrors[k]) && !moreOpen) {
        setMoreOpen(true);
        revealed = true;
      }
      if (fieldErrors.scheduled_time && !showTaskTimeField) {
        setPickTimeOpen(true);
        revealed = true;
      }
    } else {
      // From | To live under "What time?" and the repeat end in When? (owner 2026-11-10), not in More details.
      const hidden = ['provider_id', 'location', 'description'];
      if (hidden.some((k) => fieldErrors[k]) && !moreOpen) {
        setMoreOpen(true);
        revealed = true;
      }
      if ((fieldErrors.scheduled_time || fieldErrors.endTime) && !showTaskTimeField) {
        setPickTimeOpen(true);
        revealed = true;
      }
    }
    return revealed;
  }

  /**
   * SHIFT MODE save (add: ONE POST carrying every field; edit: one PATCH). Never sends `assigned_to`, the task's
   * own date or `recurrence_*`: the shift owns who, when and how often. The window check below is the only guard
   * on an EDIT (PATCH accepts any time); the server's 400 still has the last word on a create.
   */
  async function handleShiftSubmit(mode: ShiftTaskContext): Promise<void> {
    const kindOfSave = isEditing ? 'edit' : 'add';
    setShiftSaveError('');
    const trimmed = title.trim();
    const clock = recipientClock;
    const storedClock = scheduleSource?.scheduled_time ? scheduleSource.scheduled_time.slice(0, 5) : '';
    const found: FieldErrors = {};
    let reason: 'name_missing' | 'outside_window' | 'missing_time' | null = null;
    if (!trimmed) {
      found.title = t('addEvent.validation.titleRequired');
      reason = 'name_missing';
    }
    if (!clock) {
      found.scheduled_time = t('addEvent.validation.pickTime');
      // "Pick a time." (owner 2026-11-22, mobile parity): its own reason, not 'other'.
      reason = reason ?? 'missing_time';
    } else if (!timeInsideShiftWindow(clock, mode.startTime, mode.durationMinutes)) {
      found.scheduled_time = outsideShiftMessage([clock]);
      reason = reason ?? 'outside_window';
    } else if (isEditing && crossesMidnightSide(storedClock, clock, mode.startTime, mode.durationMinutes)) {
      found.scheduled_time = t('shifts:tasks.editor.sameSideOfMidnight');
      reason = reason ?? 'outside_window';
    }
    const span = timeStr && endTimeStr ? spanMinutes(timeStr, endTimeStr) : null;
    if (timeStr && endTimeStr && span === null) found.endTime = t('addEvent.validation.endTimeAfterStart');
    if (Object.keys(found).length > 0) {
      setErrors(found);
      Analytics.shiftTaskSaveFailed({ mode: kindOfSave, reason: reason ?? 'other' });
      const hidden = ['endTime'];
      const revealed = hidden.some((k) => found[k]) && !moreOpen;
      if (revealed) setMoreOpen(true);
      const focusErrors = (): void => focusFirstError(simpleFocusErrors(found, 'task'), SIMPLE_FOCUS_ORDER);
      if (revealed) setTimeout(focusErrors, 0);
      else focusErrors();
      return;
    }
    setErrors({});
    const remindersDefault =
      notificationsEnabled && reminderAtDue && !reminder24h && !reminder1h && !reminder30m && !reminder15m;
    // An add never counts as a rename (mobile parity).
    const nameChanged = isEditing ? trimmed !== (event?.title ?? '') : false;
    const timeChanged = isEditing ? clock !== storedClock : false;
    const nextDay = timeStr !== '' && clock < mode.startTime;
    setShiftBusy(true);
    try {
      let taskId: string;
      if (isEditing && targetEventId) {
        const data: Partial<CreateEventRequest> = {
          title: trimmed,
          description: editPatch(event?.description, description, { isEditing: true }),
          scheduled_time: clock,
          duration_minutes: clearOnEdit(scheduleSource?.duration_minutes, span ?? undefined, { isEditing: true }),
          notifications_enabled: notificationsEnabled,
          reminder_at_due: reminderAtDue,
          reminder_24h: reminder24h,
          reminder_1h: reminder1h,
          reminder_30m: reminder30m,
          reminder_15m: reminder15m,
        };
        await updateEvent.mutateAsync({ eventId: targetEventId, data });
        taskId = targetEventId;
        showToast(t('shifts:tasks.editor.updated'), 'success');
      } else {
        const body: CreateShiftTaskBody = {
          scheduledDate: mode.scheduledDate,
          title: trimmed,
          scheduled_time: clock,
          // An ADD from the shift is "this day only" (1.4.3 owner decision): the Every-time-this-shift choice is gone.
          only_this_day: true,
          ...(description.trim() ? { description: description.trim() } : {}),
          ...(span !== null ? { duration_minutes: span } : {}),
          ...(remindersDefault
            ? {}
            : {
                notifications_enabled: notificationsEnabled,
                reminder_at_due: reminderAtDue,
                reminder_24h: reminder24h,
                reminder_1h: reminder1h,
                reminder_30m: reminder30m,
                reminder_15m: reminder15m,
              }),
        };
        if (!shiftAddRef.current) throw new Error('shift add bridge not mounted');
        const created = await shiftAddRef.current.mutateAsync({ shift: { id: mode.shiftEventId }, body });
        taskId = created.id;
        Analytics.shiftTaskAdded({
          source: mode.source,
          oneOff: mode.repeating,
          shiftRepeats: mode.repeating,
          nextDay,
        });
        // "Add to this shift" (1.4.3): the shared per-item count, beside the task's own event above.
        Analytics.shiftItemAdded({ type: 'task', shiftRepeating: mode.repeating });
        showToast(t('shifts:tasks.added'), 'success');
      }
      Analytics.shiftTaskSaved({
        mode: kindOfSave,
        source: mode.source,
        fieldsUsed:
          (span !== null ? 1 : 0) +
          (description.trim() ? 1 : 0) +
          (!remindersDefault ? 1 : 0),
        // An edit's one-off is a fact about the task (not recurring); an add's is the only-this-day choice.
        oneOff: isEditing ? !isRecurringEdit : mode.repeating,
        nextDay,
        timeChanged,
        nameChanged,
        detailsSaved: true,
      });
      savedRef.current = true;
      leaveGuard.disarm();
      if (onShiftTaskSaved) onShiftTaskSaved({ mode: kindOfSave, taskId });
      else onClose();
    } catch (err) {
      if (isShiftTaskOutsideError(err)) {
        setErrors({ scheduled_time: t('shifts:tasks.form.errorOutside') });
        Analytics.shiftTaskSaveFailed({ mode: kindOfSave, reason: 'outside_window' });
      } else if (isShiftTaskTimeUnsupportedError(err)) {
        setErrors({
          scheduled_time: t('shifts:tasks.form.errorUnsupported', {
            date: formatDateForDisplay(mode.scheduledDate, { weekday: 'short', month: 'short', day: 'numeric' }, language),
          }),
        });
        Analytics.shiftTaskSaveFailed({ mode: kindOfSave, reason: 'unsupported' });
      } else if (isShiftEndedError(err)) {
        setShiftSaveError(t('shifts:tasks.form.errorEnded'));
        Analytics.shiftTaskSaveFailed({ mode: kindOfSave, reason: 'shift_ended' });
      } else if (isShiftInvalidDateError(err)) {
        setShiftSaveError(t('shifts:tasks.form.errorInvalidDate'));
        Analytics.shiftTaskSaveFailed({ mode: kindOfSave, reason: 'invalid_date' });
      } else if (isShiftNotFoundError(err)) {
        setShiftSaveError(t('shifts:tasks.form.errorGone'));
        Analytics.shiftTaskSaveFailed({ mode: kindOfSave, reason: 'shift_gone' });
      } else {
        const kind = classifyShiftFailure(err);
        Analytics.shiftTaskSaveFailed({
          mode: kindOfSave,
          reason: kind === 'subscription' ? 'subscription' : kind === 'permission' ? 'permission' : 'other',
        });
        if (isEditing) {
          // The update hook raised its own toast; the form stays open with the input kept.
        } else {
          // View-only, lapsed Premium or a permission change: the shared handling (toast / paywall, and the
          // form closes). Anything else (network, server) stays open with the input kept.
          const outcome = handleShiftFailure(err, 'save');
          if (outcome.close) {
            leaveGuard.disarm();
            onClose();
          } else setShiftSaveError(t('shifts:tasks.form.errorGeneric'));
        }
      }
    } finally {
      setShiftBusy(false);
    }
  }

  async function handleSubmit(formEvent: FormEvent): Promise<void> {
    formEvent.preventDefault();
    // GATE, not a fallback: every date below is derived in the CARE
    // RECIPIENT's frame, so saving before the zone resolves would write the
    // event at a New-York-derived instant and silently move it. `canEdit` is
    // already false until the detail query lands, so this is belt-and-braces —
    // but it is the one place where guessing the zone corrupts stored data.
    // Likewise the series ROOT: this save PATCHes it with the form's schedule,
    // so it must not run on an occurrence's values standing in for the root's.
    if (!canEdit || !timezone || isPending || seriesRootPending) return;

    // Before validation, so it counts EVERY attempt (mobile parity).
    Analytics.entrySaveTapped(circleId, eventType, 'form', isEditing, 'simple');

    // Shift mode has its own small payload (see `handleShiftSubmit`); everything else below is untouched.
    if (shiftMode) {
      await handleShiftSubmit(shiftMode);
      return;
    }

    const built = buildPayload(timezone);
    // WINDOW MODE: EVERY start time (the appointment's, each medication dose) must be inside the shift's window and not
    // already past; refused here, before any write. The day is checked too: the start must be on the window's day for
    // that clock (the shift's, or the next one after midnight on an overnight shift), whatever moved the form's date
    // (Fable S4). Outside the window takes precedence over past.
    const windowClocks = !windowMode
      ? []
      : isMedication
        ? doseRecipientTimes.filter((clock) => clock !== '')
        : recipientClock
          ? [recipientClock]
          : [];
    const windowOutside =
      !!windowMode &&
      (windowClocks.some((clock) => !timeInsideShiftWindow(clock, windowMode.startTime, windowMode.durationMinutes)) ||
        (!!recipientClock && recipientStartDate !== windowDayForTime(windowMode, recipientClock)));
    const windowPast =
      !!windowMode &&
      !windowOutside &&
      windowClocks.some((clock) => isEventPastDue(windowDayForTime(windowMode, clock), clock, timezone));
    const windowError = windowOutside
      ? outsideShiftMessage(windowClocks.filter((clock) => !timeInsideShiftWindow(clock, windowMode.startTime, windowMode.durationMinutes)))
      : windowPast
        ? t('shifts:add.errorPast')
        : null;
    // The appointment's END must be inside the shift too (owner 2026-11-21: only the start was checked, so "To" could
    // run past the shift end unnoticed). Said at the "To" field, naming the end time; only when the start itself fits.
    const windowSpan = windowMode && !isMedication && timeStr && endTimeStr ? spanMinutes(timeStr, endTimeStr) : null;
    const windowEndError =
      !!windowMode &&
      !windowError &&
      windowSpan !== null &&
      !!recipientClock &&
      !spanInsideShiftWindow(recipientClock, windowSpan, windowMode.startTime, windowMode.durationMinutes)
        ? outsideShiftMessage([recipientEndClock])
        : null;
    const windowErrors: FieldErrors = {
      ...(windowError ? { scheduled_time: windowError } : {}),
      ...(windowEndError ? { endTime: windowEndError } : {}),
    };
    const hasWindowErrors = Object.keys(windowErrors).length > 0;
    const blockedErrors: FieldErrors | null = !built.ok
      ? { ...built.errors, ...windowErrors }
      : hasWindowErrors
        ? windowErrors
        : null;
    if (!built.ok || blockedErrors) {
      const errs: FieldErrors = blockedErrors ?? {};
      setErrors(errs);
      Analytics.entryValidationBlocked(
        validationReason({
          hasTitle: title.trim().length > 0,
          isMedication,
          hasTime: !!timeStr,
          hasEndTime: !!endTimeStr,
          errors: errs,
        }),
        eventType
      );
      // First run: the required first-item step was blocked by the form.
      if (firstRunMode) firstRunFunnel.failed('first_item', 'validation');
      // Cover every field that can error so focus always lands on an errored
      // control — including the title id for the OTHER type and the Zod-derived
      // fields (description, location, dosage, recurrence) (WCAG SC 3.3.1).
      const revealed = revealErrorFields(errs);
      const focusErrors = (): void =>
        focusFirstError(simpleFocusErrors(errs, simpleKind), SIMPLE_FOCUS_ORDER);
      if (revealed) setTimeout(focusErrors, 0);
      else focusErrors();
      return;
    }
    setErrors({});

    // BUG 4 (owner decision): a ONE-TIME medication whose first day has passed, made to repeat, starts the series on
    // that old day (Start is locked), so each day since with no record shows as not marked. Saving is unchanged; the
    // person is asked first, once per Save tap (the confirm below calls `saveOrAsk` directly, never this check again).
    if (isEditing && event && scheduleSource && !event.parent_event_id) {
      const daysSince = pastOneOffRepeatDaysSince(scheduleSource as CalendarEvent, built.data, getDateInTimezone(timezone ?? 'America/New_York'));
      if (daysSince !== null) {
        const bucket = daysSinceBucket(daysSince);
        Analytics.medicationPastOneOffRepeatWarned({ daysSince: bucket });
        setPendingOneOffRepeat({
          data: built.data,
          withExtraDoses: extraTimes.length > 0,
          firstDay: String(scheduleSource.scheduled_date).slice(0, 10),
          bucket,
        });
        return;
      }
    }

    // EDIT only (mobile parity): saving a MEDICATION whose time already passed TODAY (care
    // recipient's timezone — never device-local) gets a non-blocking notice first; confirming
    // proceeds. CREATE has no prompt: the backend rolls the start to the next dose and the form
    // shows `startsNextDose`'s inline note under the time field.
    if (
      isEditing &&
      built.data.event_type === 'medication' &&
      built.data.scheduled_time &&
      built.data.scheduled_date === getDateInTimezone(timezone) &&
      isEventPastDue(built.data.scheduled_date, built.data.scheduled_time, timezone)
    ) {
      setPendingPastTime(built.data);
      return;
    }

    await saveOrAsk(built.data, extraTimes.length > 0);
  }

  // THE SYNCHRONOUS DOUBLE-SUBMIT GUARD. `isPending` above is React Query
  // state, committed a render AFTER the submit that started the request, so two
  // submits dispatched in the SAME tick both re-enter `handleSubmit` with the
  // flag still false — and `disabled` on the footer button is never consulted
  // by implicit form submission (Enter in a field) or a synthetic
  // `requestSubmit()`. The result is TWO CARE RECORDS: two medication series
  // for one drug, each with its own reminder schedule and its own
  // dose-confirmation stream, which doubles the denominator of the adherence
  // figure the clinician-facing report is built from.
  //
  // `handleSubmit` awaits the request, so the promise-holding form of the hook
  // is the right one: the guard is held for exactly as long as the save is in
  // flight, and released in a `finally` so a rejected save, a validation
  // failure, or the past-time notice's early return all leave the form usable.
  // `isPending` stays exactly where it is — it is the VISUAL guard (spinner,
  // disabled styling); this is the correctness one.
  const guardedSubmit = useGuardedSubmit(handleSubmit);

  // Every user-initiated close (×, Cancel, Escape) comes through here; a
  // successful save calls the `onClose` prop directly and is never an abandon.
  function handleClose(): void {
    // "Add to this shift": the editor closed without a save. A refused time still on screen is its own reason.
    if (windowMode && !savedRef.current && !windowAbandonedRef.current) {
      windowAbandonedRef.current = true;
      const shown = errors.scheduled_time;
      Analytics.shiftItemAddAbandoned({
        type: eventType,
        shiftRepeating: windowMode.repeating,
        reason:
          shown &&
          (shown === t('shifts:tasks.form.errorOutside') ||
            shown === outsideShiftMessage(
              outsideShiftClocks(doseRecipientTimes, windowMode.startTime, windowMode.durationMinutes)
            ) ||
            shown === t('shifts:add.errorPast'))
            ? 'refused_time'
            : !!errors.endTime && !!recipientEndClock && errors.endTime === outsideShiftMessage([recipientEndClock])
              ? 'refused_time'
              : 'cancel',
      });
    }
    if (!isEditing && !savedRef.current && !abandonReportedRef.current) {
      if (isMedication) {
        abandonReportedRef.current = true;
        Analytics.medicationFormAbandoned({
          lastField: lastFieldRef.current,
          hasName: title.trim().length > 0,
          hasSchedule: !!timeStr,
          entry: 'form',
          entrySource: entryOrigin,
          secondsOpen: (Date.now() - openedAtRef.current) / 1000,
        });
      } else if (eventType === 'appointment') {
        abandonReportedRef.current = true;
        Analytics.appointmentFormAbandoned({
          lastField: apptLastFieldRef.current,
          entrySource: entryOrigin,
          secondsOpen: (Date.now() - openedAtRef.current) / 1000,
        });
      }
    }
    leaveGuard.disarm();
    onClose();
  }

  /**
   * FIRST RUN v2: the x and Escape on a DIRTY first-item form ask "Discard changes?" first (mobile's
   * useDiscardChangesGuard words); a clean form closes at once, as before. "Skip for now" is an explicit
   * choice and still closes directly. Dirty = a typed name / title or dose (owner, mobile parity):
   * switching the type and the preselected times never count.
   */
  const firstRunDirty = firstRunMode && (title.trim() !== '' || dosage.trim() !== '');
  function requestDismiss(): void {
    if (firstRunDirty) {
      setConfirmDiscard(true);
      return;
    }
    // REQUIRED run: Escape / a stray close on a clean form leaves nothing.
    if (firstRunRequired) return;
    handleClose();
  }
  /** First run v2: the dialog opens on the name field, not on the x. */
  const nameFocus = useRef({ focus: () => document.getElementById(titleFieldId)?.focus() });
  nameFocus.current.focus = () => document.getElementById(titleFieldId)?.focus();

  // Hidden entirely when the user can't edit — the read-only path keeps the
  // EventDetailModal download CTA instead (Task 1.6 gating).
  if (!canEdit) return null;

  const titleFieldId = isMedication ? 'medication_name' : 'title';

  // Save sits in the dialog's pinned footer (always on screen, in add AND
  // edit) and stays disabled until every ALWAYS-required field is filled: the
  // name/title, the date, and a medication's time (an as-needed medication has
  // neither date nor time). These are exactly the fields `buildPayload` refuses
  // unconditionally; the conditional rules (end time once a start is set,
  // at least one weekday) still answer on submit with their own message.
  const requiredFilled =
    title.trim().length > 0 &&
    (isAsNeeded || dateStr !== '') &&
    (!isMedication || isAsNeeded || timeStr !== '') &&
    // Shift mode: the time is required (no "Any time").
    (!shiftMode || timeStr !== '') &&
    // Window mode: an appointment's start time is required too (no "Any time").
    (!windowMode || timeStr !== '') &&
    // First run: "Pick a time" is on, so a time is required (owner 2026-11-22: the user always picks it).
    !firstRunNeedsTime;
  // The first required field still empty, in the order the form lists them.
  const missingField: 'title' | 'date' | 'time' | null = requiredFilled
    ? null
    : title.trim().length === 0
      ? 'title'
      : !isAsNeeded && dateStr === ''
        ? 'date'
        : 'time';
  // Save is always the solid primary button. Pressing it with a field missing
  // does not save: it records WHICH field was missing (`pressedMissing`), focuses
  // it, and that field shows its normal inline error. The error is shown only
  // while that same field is still the missing one, so it clears the moment the
  // field is satisfied and never jumps to the next missing field by itself.
  const [pressedMissing, setPressedMissing] = useState<'title' | 'date' | 'time' | null>(null);
  useEffect(() => {
    if (pressedMissing !== null && pressedMissing !== missingField) setPressedMissing(null);
  }, [pressedMissing, missingField]);
  const missingMessage =
    missingField === null
      ? undefined
      : missingField === 'title'
        ? t(isMedication ? 'addEvent.validation.medicationRequired' : 'addEvent.validation.titleRequired')
        : missingField === 'date'
          ? t('addEvent.validation.dateRequired')
          : t(isMedication ? 'addEvent.validation.timeRequired' : 'addEvent.validation.pickTime');
  const missingErrorFor = (field: 'title' | 'date' | 'time'): string | undefined =>
    pressedMissing === field && missingField === field ? missingMessage : undefined;

  // Save cannot do anything yet: the recipient's zone (every date is converted
  // into it) or the series root (an edit PATCHes it) is still loading. There
  // is nothing to point the user at, so this one is a real `disabled`.
  const setupBlocked = !timezone || seriesRootPending
    // The linked-times question needs the complete roster: wait for it, never save past it.
    || (linkedRosterWanted && medicationRosterPending);

  // Save pressed with a required field missing: show that field's error and
  // scroll to AND focus it. Ids match the inputs (`title` / `medication_name`,
  // `scheduled_date`, `scheduled_time`).
  function focusMissingField(): void {
    if (missingField === null) return;
    // Save pressed with a required field empty is a blocked entry (mobile parity: the same event on the
    // same tap). "Pick a time." reports `missing_time` with the REAL type (appointment / task too).
    Analytics.entryValidationBlocked(
      missingField === 'title' ? 'missing_name' : missingField === 'time' ? 'missing_time' : 'invalid_field',
      eventType
    );
    // Shift mode: Save with the name (or the time) empty is a failed save like the other shift reasons.
    if (shiftMode && missingField === 'title') {
      Analytics.shiftTaskSaveFailed({ mode: isEditing ? 'edit' : 'add', reason: 'name_missing' });
    } else if (shiftMode && missingField === 'time') {
      Analytics.shiftTaskSaveFailed({ mode: isEditing ? 'edit' : 'add', reason: 'missing_time' });
    }
    // First run: the required first-item step was blocked by the form.
    if (firstRunMode) firstRunFunnel.failed('first_item', 'validation');
    setPressedMissing(missingField);
    // 1.4.6: on a folded medication edit the missing day / time opens its row first (its message is inside).
    const opensRow =
      foldedEdit &&
      ((missingField === 'date' && !whenOpen) || (missingField === 'time' && !timesOpen));
    if (foldedEdit && missingField === 'date') setWhenOpen(true);
    if (foldedEdit && missingField === 'time') setTimesOpen(true);
    const id =
      missingField === 'title'
        ? titleFieldId
        : missingField === 'date'
          ? 'scheduled_date'
          : simpleKind === 'medication' && !foldedEdit
            ? 'time-chips-morning'
            : 'scheduled_time';
    const focusIt = (): void => {
      // The simple forms' day and time are tiles over hidden inputs: the TILE takes focus (see PickerTile).
      const el =
        (PICKER_TILE_FIELDS.has(id) ? document.getElementById(`${id}-tile`) : null) ??
        document.getElementById(id);
      if (!el) return;
      el.scrollIntoView?.({ block: 'center' });
      el.focus({ preventScroll: true });
    };
    // A row that was folded is `hidden` until the next render: focus once it shows.
    if (opensRow) window.setTimeout(focusIt, 0);
    else focusIt();
  }

  const asNeededReasonBlock = (
    <>
        {/* AS NEEDED details: ONE optional plain note. No minimum interval, no
            maximum per day — the family decides when a dose is right, the app
            only records it. */}
        {isAsNeeded && (
          <TextField
            id="as_needed_reason"
            // No "(optional)" fragment: required fields carry the red asterisk instead (owner 2026-11-07).
            label={t('addEvent.asNeeded.reason')}
            value={asNeededReason}
            maxLength={MEDICATION_FIELD_LIMITS.asNeededReason}
            error={errors.as_needed_reason}
            placeholder={t('addEvent.asNeeded.reasonPlaceholder')}
            hint={t('addEvent.asNeeded.repeatHint')}
            onChange={(e) => {
              setAsNeededReason(e.target.value);
              clearError('as_needed_reason');
            }}
          />
        )}
    </>
  );

  const daysBlock = (
    <>
        {/* "Days of the week" — the chips reveal inline under the select, the
            way Cycle reveals its on/off inputs (mobile shows the same chips as
            a step of its Repeat sheet). */}
        {recurrence === 'days_of_week' && (
          <div className="flex flex-col gap-2">
            <DaysOfWeekPicker
              id={RECURRENCE_DAYS_ID}
              label={t('addEvent.daysOfWeek.title')}
              selected={selectedDays}
              lockedDay={lockedDay}
              lockedHintId={lockedDay != null ? RECURRENCE_DAYS_LOCK_ID : undefined}
              describedBy={errors[RECURRENCE_DAYS_ID] ? RECURRENCE_DAYS_ERROR_ID : undefined}
              // PK23: the chips are in the RECIPIENT's frame; say so only when
              // the viewer's zone differs (the dual-time hint's condition).
              note={showDualTimezone ? daysTimezoneNote : undefined}
              noteId={RECURRENCE_DAYS_NOTE_ID}
              language={language}
              onChange={(days) => {
                touchRecurrence();
                setRecurrenceDays(days);
                clearError(RECURRENCE_DAYS_ID);
              }}
            />
            {errors[RECURRENCE_DAYS_ID] && (
              <p id={RECURRENCE_DAYS_ERROR_ID} className={INPUT_ERROR}>
                <Icon name="alert-circle-outline" size="inline" />
                {errors[RECURRENCE_DAYS_ID]}
              </p>
            )}
            {/* Polite live region, always mounted while the picker is: the
                "First time" move is a consequence of a chip toggle that a
                screen-reader user would otherwise never hear about. */}
            <div aria-live="polite" className="ml-1 flex flex-col gap-1">
              {selectedDays.length > 0 && (
                <p className="m-0 text-sm text-ink-2">
                  {formatWeekdayList(selectedDays, language)}
                </p>
              )}
              {firstTimeLabel && (
                <p className="m-0 text-sm font-medium text-ink">
                  {t('addEvent.daysOfWeek.firstTime', { date: firstTimeLabel })}
                </p>
              )}
              {lockedDay != null && (
                <p id={RECURRENCE_DAYS_LOCK_ID} className="m-0 text-sm text-ink-3">
                  {t('addEvent.daysOfWeek.startLocked', { day: lockedDayName })}
                </p>
              )}
            </div>
          </div>
        )}
    </>
  );

  const cycleBlock = (
    <>
        {recurrence === 'cycle' && (
          <div className="grid grid-cols-2 gap-4">
            <TextField
              id="cycle_days_on"
              label={t('addEvent.fields.daysOn')}
              type="number"
              min={1}
              max={999}
              value={daysOn}
              onChange={(e) => setDaysOn(e.target.value)}
            />
            <TextField
              id="cycle_days_off"
              label={t('addEvent.fields.daysOff')}
              type="number"
              min={1}
              max={999}
              value={daysOff}
              onChange={(e) => setDaysOff(e.target.value)}
            />
          </div>
        )}
    </>
  );

  const asNeededNoRemindersNote = isAsNeeded ? (
    <p className="m-0 text-sm text-ink-3" data-testid="as-needed-no-reminders">
      {t('addEvent.asNeeded.remindersNone')}
    </p>
  ) : null;
  /**
   * The Reminders card. `inRow`: the simple forms' accordion under the summary row, which already says
   * "Reminders" — so the legend is visually hidden there but STAYS the fieldset's first child, keeping every
   * control in it named by the group ("Reminders").
   */
  const reminderBlockFor = (inRow: boolean) => (
    <>
        {/* Reminders — only once there is a time to fire against. */}
        {!inRow && asNeededNoRemindersNote}
        {remindersApply(eventType, timeStr) && !isAsNeeded && (
        <fieldset
          id={REMINDERS_FIELDSET_ID}
          data-testid="reminders-fieldset"
          className="m-0 flex flex-col gap-3 border-0 p-0"
        >
          <Text
            variant="sectionTitle"
            as="legend"
            className={inRow ? 'sr-only' : 'p-0 text-base!'}
          >
            {t('addEvent.reminders.section')}
          </Text>
          {/* WHERE THESE ACTUALLY GO.
              Every control below writes a flag the BACKEND acts on by sending an
              Expo push — and the web app has no push at all: no service worker,
              no Notification API, and it never registers a push token. When a
              user has none, notificationService returns `no_token` and stops;
              there is no email fallback on that path.

              STATES THE DESTINATION, NOT THE LIMITATION. This used to carry a
              second sentence — "The web app cannot send them" — which read as a
              defect of the surface the user is standing on and invited "then why
              am I setting this here?". It also overreached: the reminders are
              mostly NOT for the viewer. The escalation chain pings the care
              recipient and the other caregivers on their phones, so a web-only
              caregiver arranging their mother's doses gets exactly the outcome
              they wanted — the phrasing just implied nothing would happen.

              The case it was protecting is a web-only user with NO device, for
              whom these really do go nowhere: RemindersAppBox below speaks to
              exactly that viewer ("you", never "no one"), from their own
              `GET /push-tokens/platforms`. The member payload carries no device
              info, so this surface never speaks for anybody else.
              Owner 2026-12-01: "go to phones with the app", not "are delivered
              to the app": the viewer may not have it. */}
          <p className="m-0 text-sm text-ink-3">{t('addEvent.reminders.webDelivery')}</p>
          <RemindersAppBox />
          {/* The explainer trigger, mobile's ⓘ beside the notifications row.
              NOT folded into the `<legend>` above, in either direction: a legend
              must be the fieldset's FIRST child or it stops naming the group, so
              it cannot be wrapped in a flex row, and nesting the button inside it
              instead drags "How notifications work" into the accessible name
              every control in this fieldset inherits.

              Labelled with VISIBLE TEXT rather than an icon alone. Mobile can
              lean on a bare ⓘ because its sheet is one tap from a thumb; here
              the same glyph would be a 16px icon-only control whose only name is
              an `aria-label`, which is the weakest form this could take. */}
          <button
            type="button"
            onClick={() => setShowHowItWorks(true)}
            className="-my-2 inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 self-start rounded-md text-sm font-medium text-ink-2 underline decoration-line underline-offset-2 hover:text-ink"
          >
            <Icon name="help-circle-outline" size="inline" />
            {t('addEvent.reminders.howItWorks.button')}
          </button>
          <Toggle
            id="notifications_enabled"
            label={t('addEvent.reminders.enable')}
            hint={
              remindersOffNote ? (
                <>
                  {t('addEvent.reminders.enableHint')}
                  {/* Wired to the switch through the hint's aria-describedby, so
                      the consequence is announced with the control, not by color. */}
                  <span className="mt-1 block font-medium text-terracotta-deep">
                    {remindersOffNote}
                  </span>
                </>
              ) : (
                t('addEvent.reminders.enableHint')
              )
            }
            checked={notificationsEnabled}
            onChange={(next) => changeReminder('notificationsEnabled', next)}
          />
          {notificationsEnabled && (
            <div className="flex flex-col gap-3 rounded-xl border border-line-2 p-3">
              {/* THE ANCHOR ALERT — every event type, and a real control.
                  Apple's model: the alert at the scheduled time is the primary
                  one and the "earlier reminders" below are the optional extras.
                  It used to be a locked, medication-only statement of fact
                  ("Always on for medications"); `reminder_at_due` makes that
                  sentence false, so it is a checkbox now, first in the group.
                  A CHECKBOX, not a switch, and that distinction is the point:
                  "Enable notifications" above is the one kill switch for this entry,
                  and everything below it — the anchor included — is a selection
                  WITHIN that permission. Drawn as six identical lozenges the two
                  kinds read as duplicates of each other, which is exactly how
                  mobile already splits them (Switch vs `CheckboxRow`). */}
              <div className="flex flex-col gap-2 border-b border-line-2 pb-3">
                <Checkbox
                  id="reminder_at_due"
                  label={t('addEvent.reminders.atTime')}
                  hint={
                    reminderAtDue ? (
                      t('addEvent.reminders.atTimeHint')
                    ) : (
                      <>
                        {t('addEvent.reminders.atTimeHint')}
                        {/* Inside the checkbox's own aria-describedby hint, so
                            the consequence is announced with the control rather
                            than carried by color alone. */}
                        <span className="mt-1 block font-medium text-terracotta-deep">
                          {t(
                            showNoEarlierBeforeDose
                              ? 'addEvent.reminders.atTimeOffNoEarlier'
                              : 'addEvent.reminders.atTimeOff'
                          )}
                        </span>
                      </>
                    )
                  }
                  checked={reminderAtDue}
                  onChange={(next) => changeReminder('reminderAtDue', next)}
                />
                {/* Medication only: the escalation chain hangs off
                    notifications_enabled, not off any reminder_* flag. */}
                {isMedication && <p className="m-0 text-sm text-ink-3">{escalationNote}</p>}
              </div>
              <div
                role="group"
                aria-labelledby={EARLIER_REMINDERS_LABEL_ID}
                aria-describedby={
                  showNoneSelectedWarning ? EARLIER_REMINDERS_WARNING_ID : undefined
                }
                className="flex flex-col gap-2"
              >
                <Text variant="label" as="span" id={EARLIER_REMINDERS_LABEL_ID}>
                  {t('addEvent.reminders.additional')}
                </Text>
                <Checkbox
                  label={t('addEvent.reminders.h24')}
                  checked={reminder24h}
                  onChange={(next) => changeReminder('reminder24h', next)}
                />
                <Checkbox
                  label={t('addEvent.reminders.h1')}
                  checked={reminder1h}
                  onChange={(next) => changeReminder('reminder1h', next)}
                />
                <Checkbox
                  label={t('addEvent.reminders.m30')}
                  checked={reminder30m}
                  onChange={(next) => changeReminder('reminder30m', next)}
                />
                <Checkbox
                  label={t('addEvent.reminders.m15')}
                  checked={reminder15m}
                  onChange={(next) => changeReminder('reminder15m', next)}
                />
              </div>
            </div>
          )}
          {/* LIVE REGION, OUTSIDE the `notificationsEnabled` block.
              A screen reader only announces a change inside a region that was
              ALREADY in the accessibility tree; a region that mounts at the same
              moment as its text is typically silent. This previously sat inside
              that conditional under a comment claiming it rendered
              unconditionally, so the whole group — region included — unmounted
              on exactly the interaction whose consequence it exists to announce.
              The CONTENT stays conditional; the region does not. */}
          <div aria-live="polite">
            {/* FOLLOW-UP ALERTS ONLY (owner 2026-11-09, mobile parity, copy
                locked). Medication, master ON, "at the scheduled time" OFF and
                all four earlier reminders OFF: users read this as "fully off",
                but notifications_enabled alone still drives the 15 / 30 / 60
                minute missed-dose chain. A prominent card, not a hint line.
                ADA: amber-deep icon on amber-soft, text in ink tokens — never
                terracotta as text. */}
            {showNoEarlierBeforeDose && (
              <div
                role="note"
                aria-labelledby={FOLLOW_UP_ONLY_TITLE_ID}
                data-testid="reminders-follow-up-only-warning"
                className="flex items-start gap-2.5 rounded-xl border border-amber/40 bg-amber-soft p-3"
              >
                <span className="mt-0.5 shrink-0 text-amber-deep" aria-hidden="true">
                  <Icon name="alert-circle-outline" size="inline" />
                </span>
                <div className="min-w-0 flex-1">
                  <p id={FOLLOW_UP_ONLY_TITLE_ID} className="m-0 text-sm font-semibold text-ink">
                    {t('addEvent.reminders.followUpOnlyTitle')}
                  </p>
                  <p className="m-0 mt-1 text-sm text-ink">
                    {t('addEvent.reminders.followUpOnlyBody')}
                  </p>
                </div>
              </div>
            )}
            {showNoneSelectedWarning && (
              <p
                id={EARLIER_REMINDERS_WARNING_ID}
                className="m-0 text-sm font-medium text-terracotta-deep"
              >
                {t('addEvent.reminders.noneSelected')}
              </p>
            )}
          </div>
        </fieldset>
        )}
    </>
  );
  // ── The "Reminders" summary row (owner 2026-11-10, mobile parity) ──────────────────────────────────
  // Directly ABOVE each simple form's More details, always visible, live from the card's own state. An
  // accordion: tapping it expands the full Reminders card inline under it (and folds it again), outside More
  // details. As-needed medications have no reminders at all: no row. A task / appointment without a time cannot
  // remind yet: the OFF card, which is not pressable and expands nothing.
  const simpleReminderSummary = reminderSummary({
    eventType,
    notificationsEnabled,
    reminderAtDue,
    reminder24h,
    reminder1h,
    reminder30m,
    reminder15m,
  });
  const remindersSummaryRow =
    isAsNeeded ? null : remindersApply(eventType, timeStr) ? (
      <RemindersSummaryRow
        variant="summary"
        summary={simpleReminderSummary}
        expanded={remindersOpen}
        panelId={REMINDERS_PANEL_ID}
        onPress={() => {
          Analytics.remindersSummaryToggled(
            simpleKind,
            simpleReminderSummary.state,
            remindersOpen ? 'collapse' : 'expand'
          );
          if (!remindersOpen) setRemindersNudge((n) => n + 1);
          setRemindersOpen(!remindersOpen);
        }}
      >
        {reminderBlockFor(true)}
      </RemindersSummaryRow>
    ) : (
      // The OFF card (owner 2026-11-16): not a button, crossed-out bell, "Pick a time to turn on reminders".
      // Reminders on an untimed entry are cleared on save (reminderFlagsForSave).
      <RemindersSummaryRow variant="off" />
    );

  // SIMPLE-UI FIELDS (new medication / new appointment): defined below.
  /**
   * The end time a NEW viewer-frame start brings (the full form's time-field rules, verbatim): no start, no
   * end; a moved start moves the end (the duration is kept, PK21); a first start gets the default duration,
   * except on an edit of a row saved without one. A medication has no end.
   */
  function followEndTime(prevStart: string, nextStart: string): void {
    if (!nextStart) {
      setEndTimeStr('');
    } else if (!isMedication && endTimeStr && prevStart) {
      const shifted = shiftEndTimeStr(prevStart, nextStart, endTimeStr);
      if (shifted) setEndTimeStr(shifted);
      clearError('endTime');
    } else if (!isMedication && !endTimeStr && !isEditingWithoutDuration && !shiftMode) {
      // A first start gets the default length, as the form always did (the task too: its To tile shows it, and
      // "No end" clears it, owner 2026-11-10).
      setEndTimeStr(presetEndFor(nextStart, DEFAULT_DURATION_MINUTES));
      clearError('endTime');
    }
  }

  // ── SIMPLE LAYOUT (medication / appointment / task; owner 2026-11-10, build 11) ──────────────────────
  // Same state, same `buildPayload`, same Save: only the arrangement differs, so the API payload for a
  // given set of answers is IDENTICAL to the full form's (the payload-equality suites pin it). One order on
  // all three, on new AND edit: What → When? (Starts | Repeats until, then How often?) → What time? → Who →
  // Reminders → More details.
  const timeErrorText = errors.scheduled_time ?? missingErrorFor('time');
  const sectionHeading = (headingId: string, text: string, required = false): ReactElement => (
    <Text variant="sectionTitle" as="h3" id={headingId} className="text-base!">
      {text}
      {required && <RequiredMarker />}
    </Text>
  );

  /**
   * A chip names the RECIPIENT's wall clock ("Evening 6:00 PM" is 6 PM where the person lives), exactly
   * as on mobile. The fields hold the viewer's clock and the save converts, so the chip is converted the
   * other way with the inverse the edit hydration uses (`eventDatesFromApi`). The day is the recipient's
   * day the form is on: the start date while there is no time (it opens on the recipient's today), else
   * the recipient's day of the current time, since a chip in a far zone moves the viewer-frame date. The
   * exact instant is kept too (`chipInstant`): inside the viewer's repeated hour the fields cannot name it.
   */
  function chooseTimeChip(chip: TimeChipId | null, time: string): void {
    datesTouched.current = true;
    if (chip === null) {
      // With no time the date IS the recipient's day (`eventDatesForApi`'s date-only branch), so the day stays
      // the recipient day the time was on: the viewer-frame day of a far-zone chip would otherwise become it, and
      // the next chip would land a day off (untap-then-tap is how the multi-select chips switch).
      if (windowMode) moveViewerDay(windowMode.scheduledDate);
      else if (recipientStartDate) moveViewerDay(recipientStartDate);
      setTimeStr('');
      setChipInstant(null);
      setExtraDoses([]);
      return;
    }
    if (!timezone) return;
    const viewer = eventDatesFromApi({
      // A cleared start date falls back to the recipient's today, the day the form opened on. Window mode: the
      // shift day, or the next day for a time before the shift's start (the shift's overnight half).
      scheduledDate: windowMode
        ? windowDayForTime(windowMode, time)
        : (recipientStartDate ?? defaultNewEventDate(timezone)),
      scheduledTime: time,
      timezone,
    });
    if (!viewer.timeStr) return;
    moveViewerDay(viewer.dateStr);
    setTimeStr(viewer.timeStr);
    setChipInstant(viewer.instant ?? null);
    clearError('scheduled_time');
    completeStep('when');
    // The add-form funnel only: an edit never counts as a chip pick.
    if (!isEditing) Analytics.timeChipSelected({ chip });
  }

  /**
   * The viewer-frame start day moved because a TIME was resolved on the circle's clock (a chip, Other…, From /
   * At, a cleared time): in far zones that instant falls on another viewer day. The repeat end is held as a
   * viewer-side span from that day, so it moves by the same days: the "Repeats until" day the user picked (the
   * circle's day) stays put. A no-op when the day does not move (same / near zones, every payload suite case).
   */
  function moveViewerDay(next: string, nextCircleDay: string | null = recipientStartDate): void {
    if (next !== dateStr && dateStr && next && recurrenceEndDate) {
      // The end is held as a viewer-frame day = its circle day + (viewer start day - circle start day). It moves
      // only by the CHANGE in that offset, never by a start change the user made (`nextCircleDay` is the circle
      // day the start lands on: unchanged for a time change, the picked day for `chooseTaskDay`).
      const shift =
        recipientStartDate && nextCircleDay
          ? daysBetween(nextCircleDay, next) - daysBetween(recipientStartDate, dateStr)
          : daysBetween(dateStr, next);
      if (shift !== 0) setRecurrenceEndDate(addDays(recurrenceEndDate, shift));
    }
    setDateStr(next);
  }
  /**
   * An EXTRA dose's viewer-frame HH:MM on the RECIPIENT's clock: the clock the save sends for it, on the primary's
   * circle day (`extraDoseForApi`: the extra's own viewer day is found, never assumed to be the primary's).
   */
  function viewerToRecipient(time: string, extraInstant?: Date | null): string {
    if (!timezone || !dateStr || !time) return time;
    try {
      return timeStr
        ? extraDoseForApi({
            dateStr,
            timeStr,
            extraTimeStr: time,
            timezone,
            heldInstant,
            heldExtraInstant: extraInstant ?? extraDoses.find((d) => d.time === time)?.instant ?? null,
          }).scheduledTime
        : (eventDatesForApi({ dateStr, timeStr: time, recurrenceEndDateStr: null, timezone }).scheduledTime ?? time);
    } catch {
      return time;
    }
  }
  /**
   * A recipient HH:MM as an EXTRA dose's viewer-frame clock: the conversion "+ Another dose" made (the day is
   * the recipient's start day), so a chip picked as a second time saves exactly what that tile saved.
   */
  /** The same, with the exact instant the dose names (kept so the viewer's repeated hour survives the save). */
  function recipientToExtraDose(time: string): { time: string; instant: Date | null } {
    if (!timezone || !recipientStartDate) return { time, instant: null };
    const viewer = eventDatesFromApi({ scheduledDate: recipientStartDate, scheduledTime: time, timezone });
    return { time: viewer.timeStr || time, instant: viewer.instant ?? null };
  }
  /**
   * Every dose time the medication form holds, on the RECIPIENT's clock, one per SLOT: index 0 the primary, then the
   * extras ('' while there is no time). The chips address a custom dose by its slot.
   */
  const doseRecipientTimes = [recipientClock, ...extraDoses.map((d) => viewerToRecipient(d.time, d.instant))];
  const doseSignature = doseRecipientTimes.join(',');
  // A duplicate note is about the doses it was said for: the first change to them retires it (React's
  // "adjust state while rendering" pattern, so it can never come back when the doses later return to that set).
  if (doseDuplicate && doseDuplicate.signature !== doseSignature) setDoseDuplicate(null);
  const shownDuplicate = doseDuplicate && doseDuplicate.signature === doseSignature ? doseDuplicate : null;
  /**
   * Dose times are UNIQUE: a custom pick for `slot` on circle clock `clock` that another dose already has (a preset,
   * the first time, another custom) is refused, said, and counted. True = refused; the caller changes nothing.
   */
  function refuseDuplicateDose(slot: number, clock: string, source: DoseDuplicateSource): boolean {
    if (isEditing || !clock) return false;
    const hhmm = clock.slice(0, 5);
    if (!doseRecipientTimes.some((other, i) => i !== slot && other !== '' && other.slice(0, 5) === hhmm)) return false;
    // Once per attempt: the column picker commits on every click, so dwelling on the same time counts once.
    if (!(doseDuplicate && doseDuplicate.slot === slot && doseDuplicate.time === hhmm)) {
      Analytics.doseTimeDuplicateBlocked({ source });
    }
    setDoseDuplicate({ slot, time: hhmm, signature: doseSignature });
    return true;
  }
  /** A custom dose chip's picker (Fix13): change THAT dose's time in place. */
  function changeDoseTime(slot: number, next: string): void {
    setOtherTarget(null);
    if (slot === 0) {
      if (refuseDuplicateDose(0, next, 'custom_chip')) return;
      chooseRecipientTime(next);
      return;
    }
    const dose = recipientToExtraDose(next);
    if (refuseDuplicateDose(slot, viewerToRecipient(dose.time, dose.instant), 'custom_chip')) return;
    setExtraDoses((prev) => prev.map((d, i) => (i === slot - 1 ? dose : d)));
  }
  /** A custom dose chip's "×": remove that dose (the medication's own time hands over to the next, as untapping). */
  function removeDose(slot: number, time: string): void {
    if (slot === 0) {
      toggleDoseChip(time, null, true);
      return;
    }
    setOtherTarget(null);
    setExtraDoses((prev) => prev.filter((_, i) => i !== slot - 1));
  }
  /** One medication row per time (create only): the primary plus at most three extras. */
  const doseTimesFull = !isEditing && timeStr !== '' && extraTimes.length >= 3;

  /**
   * A tap on a "What time?" chip (owner 2026-11-10, A2). A NEW medication's chips are multi-select: the first
   * time chosen is the form's own (`chooseTimeChip`, as before), each further one an extra dose saved as its own
   * medication (what "+ Another dose" did, at that chip's time); un-choosing the primary moves the next time up.
   * An EDIT holds one dose (it cannot see its siblings): a chip replaces the time, the lit chip clears it.
   */
  function toggleDoseChip(time: string, chip: TimeChipId | null, wasOn: boolean): void {
    setOtherTarget(null);
    const pick = (): void => {
      if (chip) chooseTimeChip(chip, time);
      else chooseRecipientTime(time);
    };
    if (isEditing || !timeStr) {
      if (wasOn) chooseTimeChip(null, '');
      else pick();
      return;
    }
    if (!wasOn) {
      if (extraTimes.length < 3) setExtraDoses((prev) => [...prev, recipientToExtraDose(time)]);
      return;
    }
    if (time === recipientClock) {
      if (extraTimes.length === 0) {
        chooseTimeChip(null, '');
        return;
      }
      const [next, ...rest] = extraDoses;
      chooseRecipientTime(viewerToRecipient(next.time, next.instant));
      setExtraDoses(rest);
      return;
    }
    const index = extraTimes.findIndex((extra) => viewerToRecipient(extra) === time);
    if (index !== -1) setExtraDoses((prev) => prev.filter((_, i) => i !== index));
  }

  /** "Other…" opened: it sets the form's own time (an edit, or no time yet), else the next extra dose. */
  function openOtherTime(): void {
    setDoseDuplicate(null);
    if (!isEditing) Analytics.timeChipSelected({ chip: 'other' });
    setOtherTarget(isEditing || !timeStr ? 'primary' : extraTimes.length);
  }
  const otherTargetResolved: 'primary' | number =
    otherTarget ?? (isEditing || !timeStr ? 'primary' : extraTimes.length);
  /** What the "Other…" picker shows: its target's time on the RECIPIENT's clock ('' for a new extra). */
  const otherTargetSlot = otherTargetResolved === 'primary' ? 0 : otherTargetResolved + 1;
  const otherTimeValue =
    shownDuplicate && shownDuplicate.slot === otherTargetSlot
      ? shownDuplicate.time
      : otherTargetResolved === 'primary'
        ? recipientClock
        : viewerToRecipient(extraTimes[otherTargetResolved] ?? '');
  /** A time from "Other…" (the RECIPIENT's clock): it becomes its own chip ("2:30 PM / Other"). */
  function chooseOtherTime(next: string): void {
    const target = otherTargetResolved;
    setOtherTarget(target);
    if (target === 'primary') {
      chooseRecipientTime(next);
      if (next) completeStep('when');
      return;
    }
    if (!next) {
      setExtraDoses((prev) => prev.filter((_, i) => i !== target));
      setOtherTarget(null);
      return;
    }
    const dose = recipientToExtraDose(next);
    if (refuseDuplicateDose(target + 1, viewerToRecipient(dose.time, dose.instant), 'other')) return;
    setExtraDoses((prev) =>
      target < prev.length ? prev.map((d, i) => (i === target ? dose : d)) : prev.length < 3 ? [...prev, dose] : prev
    );
  }

  /**
   * The "Other time" field's value, typed on the RECIPIENT's clock: the SAME conversion a chip makes
   * (`chooseTimeChip`), so typing 7:15 saves exactly what a "7:15" chip would, and exactly what typing the viewer's
   * converted clock in the old viewer-frame field saved (the stored pair is the recipient's naive `HH:MM` on the
   * recipient's day either way). The day is the recipient's day the form is on; the viewer-frame date moves with it
   * in far-apart zones. The exact instant is held (`chipInstant`), so a time in the VIEWER's repeated hour keeps its
   * own reading. Re-typing the current value changes nothing.
   */
  function chooseRecipientTime(next: string): void {
    datesTouched.current = true;
    clearError('scheduled_time');
    if (!next) {
      // With no time the date IS the circle's day: restore it (a far-zone time had moved the viewer day).
      if (windowMode) moveViewerDay(windowMode.scheduledDate);
      else if (recipientStartDate) moveViewerDay(recipientStartDate);
      setTimeStr('');
      setChipInstant(null);
      setEndTimeStr('');
      return;
    }
    if (!timezone || next === recipientClock) return;
    const viewer = eventDatesFromApi({
      scheduledDate: windowMode
        ? windowDayForTime(windowMode, next)
        : (recipientStartDate ?? defaultNewEventDate(timezone)),
      scheduledTime: next,
      timezone,
    });
    if (!viewer.timeStr) return;
    moveViewerDay(viewer.dateStr);
    setTimeStr(viewer.timeStr);
    setChipInstant(viewer.instant ?? null);
    // A task's end follows its start exactly as the full form's time field made it (the med form has none).
    if (!isMedication) followEndTime(timeStr, viewer.timeStr);
  }

  /**
   * The simple task form's day ("Today" / "Tomorrow" / the "Other day" field): a day on the RECIPIENT's
   * calendar, the day the save sends. With no time a date-only value IS the recipient's day. With a time, the
   * same recipient wall clock is re-resolved on the new day (as a chip or the time field resolves one), which
   * can move the viewer-frame date and, across a DST change, the viewer clock; the end follows so the
   * duration is kept.
   */
  function chooseTaskDay(day: string): void {
    datesTouched.current = true;
    clearError('scheduled_date');
    if (day) completeStep('when');
    if (!day || !timeStr || !timezone || !recipientClock) {
      setDateStr(day);
      return;
    }
    const viewer = eventDatesFromApi({ scheduledDate: day, scheduledTime: recipientClock, timezone });
    if (!viewer.timeStr) return;
    moveViewerDay(viewer.dateStr, day);
    setTimeStr(viewer.timeStr);
    setChipInstant(viewer.instant ?? null);
    followEndTime(timeStr, viewer.timeStr);
  }

  /**
   * The task's end on the RECIPIENT's clock (the clock its start is typed on): the recipient start plus the
   * duration the viewer-frame pair holds (a delta, frame-independent). Typing one converts back the same way,
   * so the saved `duration_minutes` is the span between the two times as typed.
   */
  const recipientEndClock = (() => {
    if (!recipientClock || !timeStr || !endTimeStr) return '';
    const span = spanMinutes(timeStr, endTimeStr);
    return span === null ? '' : endTimeForDuration(recipientClock, span);
  })();
  function chooseRecipientEndTime(next: string): void {
    // A picked end owns the form like a picked start: the hydration resync must not reset it.
    datesTouched.current = true;
    clearError('endTime');
    if (!next || !recipientClock || !timeStr) {
      setEndTimeStr(next);
      return;
    }
    const span = spanMinutes(recipientClock, next);
    setEndTimeStr(span === null ? next : endTimeForDuration(timeStr, span));
  }

  /** An HH:MM as the viewer reads it (12 / 24 hour). */
  const clockText = (hhmm: string): string => clockTextFor(hhmm, hourCycle);
  /**
   * The refusal for times outside the shift: names WHICH ones ("Outside this shift: 9:00 PM, 10:00 PM. ..."), unique
   * and ascending on the circle's clock; the bare "Pick a time inside this shift." only when none is known.
   */
  function outsideShiftMessage(clocks: string[]): string {
    const unique = [...new Set(clocks.filter(Boolean).map((clock) => clock.slice(0, 5)))].sort();
    return unique.length > 0
      ? t('shifts:tasks.form.errorOutsideTimes', { times: unique.map(clockText).join(', ') })
      : t('shifts:tasks.form.errorOutside');
  }
  /** "11:00 – 11:30 AM": the shared AM / PM said once when both ends have it (else both in full). */
  const clockRangeText = (from: string, to: string): string => clockRangeTextFor(from, to, hourCycle);
  /** "a, b and c" with the locale's joiner. */
  const listText = (items: string[]): string =>
    items.length <= 1
      ? (items[0] ?? '')
      : `${items.slice(0, -1).join(', ')} ${t('addEvent.simple.listAnd')} ${items[items.length - 1]}`;
  /**
   * The new medication's dose summary under "What time?" (owner 2026-11-11, mobile parity): what the save creates,
   * in time order ("2 doses a day · 8:00 AM, 9:00 PM"). "a day" only on Every day; any other repeat says "2 doses ·
   * …", which stays true. Its note is its own line (`doseSummaryNote`, design B). None with no dose, on When needed,
   * or on an edit (it holds one row of a medication whose other doses it cannot see).
   */
  const summaryClocks = [...new Set(doseRecipientTimes.filter(Boolean).map((time) => time.slice(0, 5)))].sort();
  const doseSummaryText = ((): string | null => {
    if (isEditing || !isMedication || isAsNeeded || summaryClocks.length === 0) return null;
    const count = summaryClocks.length;
    const times = summaryClocks.map(clockText).join(', ');
    return recurrence === 'daily'
      ? t('addEvent.simple.doseSummaryDaily', { count, times })
      : t('addEvent.simple.doseSummary', { count, times });
  })();
  /**
   * The summary's own second line (design B, owner 2026-11-11, mobile parity): one dose invites a second ("Taken more
   * than once a day? Tap another time."; a non-daily repeat drops "a day"), announced with the summary; two or more
   * with a preset among them say how to remove one (never announced); at the 4-dose limit, or custom doses only,
   * nothing.
   */
  const doseSummaryNote = ((): { text: string; announce: boolean } | null => {
    const count = summaryClocks.length;
    if (!doseSummaryText || count === 0 || count >= 4) return null;
    if (count === 1) {
      return {
        text: recurrence === 'daily' ? t('addEvent.simple.doseSummaryAddDaily') : t('addEvent.simple.doseSummaryAdd'),
        announce: true,
      };
    }
    return summaryClocks.some((clock) => chipForTime(clock) !== null)
      ? { text: t('addEvent.simple.doseSummaryRemoveHint'), announce: false }
      : null;
  })();
  /**
   * "Tap every time it's taken." under "What time?" (owner 1.4.1 (15), design B, mobile parity): the chips are
   * multi-select on a NEW scheduled medication. The summary's rules minus the dose count (an edit holds one time;
   * When needed has no chips). Plain text read in order, and the chips group's description (aria-describedby).
   */
  const doseTimesHint = isEditing || !isMedication || isAsNeeded ? null : t('addEvent.simple.doseTimesHint');
  /** The doses whose time already passed today (they start with the next dose), as circle clocks in time order. */
  const pastDoseClocks = [
    ...new Set(
      doseRecipientTimes.flatMap((clock, slot) =>
        clock &&
        (slot === 0
          ? startsNextDose
          : extraDoseStartsNext(extraDoses[slot - 1]?.time ?? '', extraDoses[slot - 1]?.instant ?? null))
          ? [clock.slice(0, 5)]
          : []
      )
    ),
  ].sort();
  /**
   * THE ZONE CAPTION under "What time?" (owner 2026-11-10, build 11), ONLY when the viewer's zone differs from
   * the circle's: the circle's time first (the tiles and chips are on its clock), then the same instant on the
   * viewer's: "Denver time · 10:00 AM your time (New York)", "… 10:00 AM and 8:00 PM your time (New York)",
   * "… 11:00 – 11:30 AM your time (New York)". The viewer's clock is the fields' own (the viewer-frame state), so
   * nothing is converted here. Replaces the older "Your time / X's time" and "Times are for X" lines.
   */
  /**
   * The caption's "your time" range for a timed appointment / task (BC-4): the START is the viewer's own clock, the
   * END is the circle's end wall time (circle start + the duration, wall minutes) resolved to an instant and read on
   * the viewer's clock. "Viewer start clock + duration" is an hour off when exactly one of the two zones changes
   * clocks inside the span. Null (the caller falls back to the viewer-frame pair) while a piece is missing.
   */
  function viewerCaptionRange(): string | null {
    if (!timezone || !recipientStartDate || !recipientClock || !timeStr || !endTimeStr) return null;
    const durationMinutes = spanMinutes(timeStr, endTimeStr);
    if (durationMinutes === null) return null;
    try {
      return viewerRangeForCaption({
        scheduledDate: recipientStartDate,
        startHm: recipientClock,
        durationMinutes,
        circleZone: timezone,
        viewerZone: deviceTimezone,
        cycle: hourCycle,
      });
    } catch {
      return null;
    }
  }
  /**
   * The dose caption lists the doses in the SAME order as the summary (ascending circle clock), not in tap order:
   * each dose keeps its own viewer clock, only the order follows the circle's.
   */
  function medCaptionTimes(): string {
    const byClock = new Map<string, string>();
    [timeStr, ...extraTimes].forEach((viewerTime, slot) => {
      const clock = (doseRecipientTimes[slot] ?? '').slice(0, 5);
      if (viewerTime && clock && !byClock.has(clock)) byClock.set(clock, clockText(viewerTime));
    });
    return listText([...byClock.keys()].sort().map((clock) => byClock.get(clock) as string));
  }
  const zoneCaptionTimes =
    simpleKind === 'medication'
      ? medCaptionTimes()
      : timeStr
        ? endTimeStr
          ? (viewerCaptionRange() ?? clockRangeText(timeStr, endTimeStr))
          : clockText(timeStr)
        : '';
  const zoneCaption =
    showDualTimezone && timezone && zoneCaptionTimes
      ? t('addEvent.simple.zoneCaption', {
          circleZone: recipientZone || timezone,
          times: zoneCaptionTimes,
          yourZone: getTimezoneLabel(deviceTimezone) || deviceTimezone,
        })
      : null;
  // "Shift hours: 1:00 AM – 8:00 PM", naming the circle's zone when the viewer is in another one (owner 2026-11-21:
  // a bare "Between 1:00 AM and 8:00 PM" under a two-zone caption had no subject and no zone).
  const shiftHoursHint = (start: string, end: string) =>
    showDualTimezone && timezone
      ? t('shifts:tasks.form.timeHintZone', { start, end, zone: recipientZone || timezone })
      : t('shifts:tasks.form.timeHint', { start, end });
  const zoneCaptionLine = zoneCaption ? (
    <Text variant="caption" as="p" id="time-zone-caption" data-testid="time-zone-caption">
      {zoneCaption}
    </Text>
  ) : null;

  /** A value tile's look (owner 2026-11-10): outlined, label small over the value, a trailing chevron. */
  const valueTileClass = (invalid: boolean, disabled: boolean): string =>
    // flex-1: the two tiles of a row are as tall as each other (a value that wraps in one tile,
    // "Wed, Nov 18" / "No se repite", no longer leaves its neighbour short).
    `${CHOICE_TILE_BOX} w-full min-w-0 flex-1 ${invalid ? 'border-terracotta text-ink hover:bg-bg-2' : CHIP_UNSELECTED}${disabled ? ' cursor-default opacity-50' : ' cursor-pointer'}`;
  const valueTileContent = (label: string, value: string, chevron = true): ReactElement => (
    <>
      <span className={VALUE_TILE_LABEL}>{label}</span>
      {/* The name reads "Starts Tue, Nov 10": a space between the lines in every accessibility tree. */}{' '}
      <span className="flex max-w-full items-center gap-1 text-base font-medium text-ink">
        <span className="min-w-0 tabular-nums">{value}</span>
        {chevron && <Icon name="chevron-forward" size="inline" className="text-ink-2" />}
      </span>
    </>
  );
  /**
   * A value tile that IS its picker (PickerTile). `clear` (owner 2026-11-10, Fix13): an OPTIONAL value is cleared
   * INSIDE the tile, by a trailing "×" that is its own 44px button with its own name ("Clear repeat end"),
   * replacing the chevron while there is a value; the picker itself has no separate clear. Clearing returns
   * focus to the tile (the × is gone).
   */
  const valueTile = (p: {
    kind: 'date' | 'time';
    inputId: string;
    label: string;
    testId: string;
    value: string;
    display: string;
    onChange: (next: string) => void;
    today?: string;
    min?: string;
    disabled?: boolean;
    invalid?: boolean;
    describedBy?: string;
    clear?: string;
  }): ReactElement => {
    const clearable = !!p.clear && p.value !== '' && !p.disabled;
    const tile = (className: string): ReactElement => (
      <PickerTile
        kind={p.kind}
        inputId={p.inputId}
        inputLabel={p.label}
        testId={p.testId}
        value={p.value}
        today={p.today}
        min={p.min}
        clearLabel={null}
        disabled={p.disabled}
        invalid={p.invalid}
        describedBy={p.describedBy}
        className={className}
        onChange={p.onChange}
      >
        {valueTileContent(p.label, p.display, !clearable)}
      </PickerTile>
    );
    if (!clearable) return tile(valueTileClass(!!p.invalid, !!p.disabled));
    return (
      <div
        data-testid={`${p.testId}-box`}
        className={`${VALUE_TILE_CLEARABLE_BOX} ${p.invalid ? 'border-terracotta' : 'border-line-strong'}`}
      >
        {tile(VALUE_TILE_CLEARABLE_BODY)}
        <button
          type="button"
          aria-label={p.clear}
          data-testid={`${p.testId}-clear`}
          onClick={() => {
            p.onChange('');
            requestAnimationFrame(() => document.getElementById(`${p.inputId}-tile`)?.focus());
          }}
          className={VALUE_TILE_CLEAR_BUTTON}
        >
          <Icon name="close-outline" size="row" />
        </button>
      </div>
    );
  };
  const fieldError = (id: string, text: string | undefined): ReactElement | null =>
    text ? (
      <p id={`${id}-error`} role="alert" className={INPUT_ERROR}>
        <Icon name="alert-circle-outline" size="inline" />
        {text}
      </p>
    ) : null;
  const dayText = (day: string): string =>
    day
      ? formatDateForDisplay(day, { weekday: 'short', month: 'short', day: 'numeric' }, language)
      : t('common:datePicker.open');

  // ── When?: Starts | Repeats until (owner 2026-11-10, build 11) ──────────────────────────────────────
  // Two value tiles side by side, each the date picker itself (PickerTile). On all three forms the days are the
  // CIRCLE's (recipient's) calendar, as the times are its clock (owner: the tiles show and pick the circle's
  // date and time). The state stays the viewer-frame pair: a picked day is re-resolved with the same recipient
  // clock (`chooseTaskDay`, the task form's converter) and the repeat end keeps its span (`recipientRepeatEnd`
  // / `chooseRecipientRepeatEnd`), so the save is the circle-local pair it always was. "Repeats until" reads
  // "Never" when blank (its picker's clear is "No end date"); with Once it stays in place, disabled, "Doesn't
  // repeat" (no layout jump). An end before the start is said at that tile, live and on Save.
  const startTileValue = recipientStartDate ?? '';
  const startTileToday = recipientPickerToday;
  const repeatsAtAll = recurrence !== 'none' && recurrence !== 'as_needed';
  const repeatEndTileValue = repeatsAtAll ? recipientRepeatEnd : '';
  const startTileError = errors.scheduled_date ?? missingErrorFor('date');
  const repeatEndError =
    errors.recurrence_end_date ??
    (repeatEndBeforeStart ? t('shifts:validation.repeatEndBeforeStart') : undefined);
  // WINDOW MODE: the Starts tile is the task's read-only locked day (no picker), with the small "Locked to shift" hint.
  const windowStartsTile = windowMode ? (
    <div className="flex min-w-0 flex-col gap-1">
      <div
        // card-shell-ok: read-only value tile matching the "When" tiles, not a card
        className="flex min-w-0 flex-col gap-1 rounded-xl border border-line bg-bg-2 px-3 py-2"
        data-testid="shift-window-locked-day"
      >
        <span className={VALUE_TILE_LABEL}>{t('addEvent.simple.starts')}</span>
        <span className="text-base font-medium text-ink">
          {/* The day the entry saves on: the next one for an after-midnight time on an overnight shift (Fable S3). */}
          {t('shifts:tasks.editor.lockedDay', {
            date: dayText(recipientClock ? windowDayForTime(windowMode, recipientClock) : windowMode.scheduledDate),
            shift: windowMode.title,
          })}
        </span>
      </div>
      <Text variant="caption" data-testid="shift-window-locked-hint">
        {t('shifts:add.lockedHint')}
      </Text>
    </div>
  ) : null;
  const windowEndClock = windowMode
    ? shiftEnd(windowMode.scheduledDate, windowMode.startTime, windowMode.durationMinutes).time
    : '';
  // WINDOW MODE: "Shift hours: 9:00 AM – 5:00 PM", as under a shift task's time.
  const windowTimeHint = windowMode ? (
    <Text variant="caption" data-testid="shift-window-time-hint">
      {shiftHoursHint(clockText(windowMode.startTime), clockText(windowEndClock))}
    </Text>
  ) : null;
  // The tip target (appt_when / task_when) is the TILES grid itself. Each tile's error text sits in a second grid
  // BELOW it (same two columns), outside the target, so the highlight hugs the tiles and never covers the error.
  const whenDateTilesFor = (tip?: ReturnType<typeof tipTargetProps>): ReactElement => (
    <div className="flex flex-col gap-1">
    <div className="grid grid-cols-2 gap-2" data-testid="when-date-tiles" {...tip}>
      {windowStartsTile ?? (
      <div className="flex min-w-0 flex-col gap-1">
        {valueTile({
          kind: 'date',
          inputId: 'scheduled_date',
          label: t('addEvent.simple.starts'),
          testId: 'starts-tile',
          value: startTileValue,
          display: dayText(startTileValue),
          today: startTileToday,
          disabled: startLocked,
          invalid: !!startTileError,
          describedBy: startTileError ? 'scheduled_date-error' : undefined,
          onChange: chooseTaskDay,
        })}
      </div>
      )}
      {!windowMode && (
      <div className="flex min-w-0 flex-col gap-1">
        {valueTile({
          kind: 'date',
          inputId: 'recurrence_end_date',
          label: t('addEvent.simple.repeatsUntil'),
          testId: 'repeats-until-tile',
          value: repeatEndTileValue,
          display: !repeatsAtAll
            ? t('addEvent.simple.doesntRepeat')
            : repeatEndTileValue
              ? dayText(repeatEndTileValue)
              : t('addEvent.simple.never'),
          min: startTileValue || undefined,
          today: startTileToday,
          disabled: !repeatsAtAll,
          invalid: !!repeatEndError,
          describedBy: repeatEndError ? 'recurrence_end_date-error' : undefined,
          // Optional: "Mar 1 ×", and × back to "Never".
          clear: t('addEvent.simple.clearRepeatEnd'),
          onChange: (next) => {
            datesTouched.current = true;
            chooseRecipientRepeatEnd(next);
            clearError('recurrence_end_date');
          },
        })}
      </div>
      )}
    </div>
    {(startTileError || repeatEndError) && (
      <div className="grid grid-cols-2 gap-2" data-testid="when-date-errors">
        <div className="min-w-0">{fieldError('scheduled_date', startTileError)}</div>
        {!windowMode && <div className="min-w-0">{fieldError('recurrence_end_date', repeatEndError)}</div>}
      </div>
    )}
    </div>
  );
  const whenDateTiles = whenDateTilesFor();

  // ── What time? on the appointment and task forms (owner 2026-11-10, build 11) ─────────────────────
  // A small choice, "Pick a time | Any time"; with Pick a time, value tiles that ARE the time picker: the
  // appointment's From | To, the task's At. Every time is on the CIRCLE's (recipient's) clock, as the
  // medication chips are, with the viewer's under them in the zone caption; the state stays the viewer-frame
  // pair (`chooseRecipientTime` / `chooseRecipientEndTime`, the task form's converters), so the save is
  // unchanged. To starts at From + 30 minutes and keeps the length when From moves (`followEndTime`, as today).
  // No length chips.
  const timeChoice = (id: 'appt-time' | 'task-time'): ReactElement => (
    <ChipSelect
      id={id}
      label={t('addEvent.simple.whatTime')}
      allowDeselect={false}
      options={[
        { value: 'pick', label: t('addEvent.simple.pickTime') },
        { value: 'any', label: t('addEvent.simple.anyTime') },
      ]}
      value={showTaskTimeField ? 'pick' : 'any'}
      onChange={(next) => {
        if (next === 'pick') {
          setPickTimeOpen(true);
          requestAnimationFrame(() => document.getElementById('scheduled_time-tile')?.focus());
          return;
        }
        if (next !== 'any') return;
        setPickTimeOpen(false);
        chooseRecipientTime('');
        completeStep('when');
      }}
    />
  );
  const fromTileError = errors.scheduled_time ?? (simpleKind === 'medication' ? undefined : missingErrorFor('time'));
  const startTimeTile = (label: string, testId: string): ReactElement => (
    <div className="flex min-w-0 flex-col gap-1">
      {valueTile({
        kind: 'time',
        inputId: 'scheduled_time',
        label,
        testId,
        value: recipientClock,
        display: recipientClock ? clockText(recipientClock) : t('shifts:form.chooseTime'),
        invalid: !!fromTileError,
        describedBy:
          [fromTileError ? 'scheduled_time-error' : '', zoneCaption ? 'time-zone-caption' : '']
            .filter(Boolean)
            .join(' ') || undefined,
        onChange: (next) => {
          chooseRecipientTime(next);
          if (next) completeStep('when');
        },
      })}
      {fieldError('scheduled_time', fromTileError)}
    </div>
  );


  const detailsBlock = (
    <TextArea
      id="description"
      label={isMedication ? t('addEvent.fields.instructions') : t('addEvent.fields.details')}
      value={description}
      rows={3}
      maxLength={EVENT_FIELD_LIMITS.description}
      error={errors.description}
      placeholder={
        isMedication ? t('addEvent.placeholders.instructions') : t('addEvent.placeholders.details')
      }
      onChange={(e) => {
        setDescription(e.target.value);
        clearError('description');
      }}
    />
  );

  // ── "How often?" on the medication and appointment forms (owner 2026-11-08, "cohesiveness") ──
  // The task / shift form's grid: the common answers as tiles, then "Custom…" opening the rarer repeats in
  // place (the day chips and the cycle inputs under it). Same `chooseRecurrence` as the Repeat select it
  // replaces, so the save is unchanged (medPayloadEquality / apptPayloadEquality pin it).
  const sharedCustomRepeatOptions = [
    { value: 'every_other_day', label: t('addEvent.simple.everyOtherDay') },
    { value: 'cycle', label: t('addEvent.simple.daysOnOff') },
    { value: 'days_of_week', label: t('addEvent.simple.someDays') },
    { value: 'monthly', label: t('addEvent.simple.monthly') },
    { value: 'yearly', label: t('addEvent.simple.yearly') },
  ];
  function howOftenGrid(
    main: Array<{ value: string; label: string }>,
    custom: Array<{ value: string; label: string }>,
    locked: boolean
  ): ReactElement {
    // A stored rule no tile names lights nothing (it is named under the grid).
    const mainValue = !unshownRuleLabel && main.some((o) => o.value === recurrence) ? recurrence : null;
    const customSelected = !unshownRuleLabel && custom.some((o) => o.value === recurrence);
    const customShown = !locked && (taskCustomOpen || customSelected);
    const pick = (next: string | null): void => {
      if (!next) return;
      chooseRecurrence(next as RecurrenceChoice);
      completeStep('how_often');
    };
    return (
      <>
        <div className="grid grid-cols-2 gap-2 [&_[role=radio]]:w-full [&>button]:w-full">
          <ChipSelect
            id="how-often"
            label={t('addEvent.simple.howOften')}
            variant="tile"
            contents
            allowDeselect={false}
            disabled={locked}
            options={main}
            value={mainValue}
            onChange={(next) => {
              pick(next);
              if (next) setTaskCustomOpen(false);
            }}
          />
          <ChoiceTileButton
            testId="repeat-custom"
            label={t('addEvent.simple.custom')}
            selected={customSelected}
            expanded={customShown}
            disabled={locked}
            onClick={() => {
              // While a custom rule is the answer the options stay open (the choice lives there).
              if (customSelected) return;
              setTaskCustomOpen(!taskCustomOpen);
            }}
          />
        </div>
        {customShown && (
          <Card
            variant="outlined"
            padding="none"
            className="flex flex-col gap-2 p-3"
            data-testid="repeat-custom-panel"
          >
            <Eyebrow id="sf-repeat-custom">{t('addEvent.simple.customHeading')}</Eyebrow>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 [&_[role=radio]]:w-full">
              <ChipSelect
                id="how-often-custom"
                label={t('addEvent.simple.customHeading')}
                variant="tile"
                contents
                allowDeselect={false}
                options={custom}
                value={customSelected ? recurrence : null}
                onChange={pick}
              />
            </div>
          </Card>
        )}
        {unshownRuleLabel && (
          <Text variant="caption" data-testid="how-often-summary">
            {unshownRuleLabel}
          </Text>
        )}
        {daysBlock}
        {cycleBlock}
      </>
    );
  }

  // The photo, refill tracking and prescription details (mobile's `medPhotoRow` + `medAdditionalFields`).
  // On an edit they appear once the stored values have loaded; if that read failed they stay hidden
  // (and the save leaves those columns alone) rather than show empty fields that would not save.
  const medicationExtraFields =
    isMedication && medDetailsLoad === 'ready' ? (
      <>
        <MedicationPhotoField
          previewUrl={photoPreviewUrl}
          onPick={pickPhoto}
          onRemove={removePhoto}
          disabled={isPending}
        />
        <MedicationRefillFields
          state={medDetails}
          onChange={(next) => {
            setMedDetails((prev) => ({ ...prev, ...next }));
            if ('alertDaysBefore' in next) clearError('alert_days_before');
          }}
          asNeeded={isAsNeeded || isAsNeededEdit}
          refillsManagedElsewhere={medHydration?.refillsManagedElsewhere ?? false}
          countable={pillsCountable}
          isEditing={isEditing}
          doseTimeCount={doseTimeCount}
          derivedPerDay={derivedPerDay}
          supplyRate={supplyRate}
          alertDaysError={errors.alert_days_before}
          disabled={isPending}
        />
      </>
    ) : null;

  // The medication's When? content: under its heading on a new medication, in the folded row on an edit (1.4.6).
  const medWhenBody = (
    <>
        {/* As needed has no start, end or time (the server pins it): the tiles go, How often? stays. */}
        {!isAsNeeded && whenDateTiles}
        {/* Every day / Every week / When needed / Custom… (Once and the rarer repeats). Scheduled <-> as
            needed is locked after create (the server refuses it): an edit of a scheduled medication never
            offers "When needed"; an as-needed one shows it lit and the whole choice disabled. */}
        {!windowMode && howOftenGrid(
          [
            { value: 'daily', label: t('addEvent.simple.everyDay') },
            { value: 'weekly', label: t('addEvent.simple.everyWeek') },
            ...((isEditing && !isAsNeededEdit) || windowMode
              ? []
              : [{ value: 'as_needed', label: t('addEvent.simple.whenNeeded') }]),
          ],
          // "Once" (a one-off dose) has no tile of its own on a medication: it lives behind Custom….
          [{ value: 'none', label: t('addEvent.simple.once') }, ...sharedCustomRepeatOptions],
          isAsNeededEdit
        )}
        {isAsNeededEdit && (
          <p className="m-0 text-sm text-ink-2" data-testid="as-needed-locked-how-often">
            {t('addEvent.asNeeded.lockedRepeat')}
          </p>
        )}
        {asNeededReasonBlock}
    </>
  );

  // ── EDIT MEDICATION, FOLDED ROWS (1.4.6) ─────────────────────────────────────────────────────────────
  const shortDate = (day: string): string => formatDateForDisplay(day, { month: 'short', day: 'numeric' }, language);
  const repeatText = ((): string => {
    if (unshownRuleLabel) return unshownRuleLabel;
    switch (recurrence) {
      case 'daily':
        return t('addEvent.simple.everyDay');
      case 'weekly':
        return t('addEvent.simple.everyWeek');
      case 'days_of_week':
        return formatWeekdayList(selectedDays, language) || t('addEvent.simple.someDays');
      case 'every_other_day':
        return t('addEvent.simple.everyOtherDay');
      case 'cycle':
        return t('recurrence.cycle', { on: parseInt(daysOn, 10) || 7, off: parseInt(daysOff, 10) || 7 });
      case 'monthly':
        return t('addEvent.simple.monthly');
      case 'yearly':
        return t('addEvent.simple.yearly');
      default:
        return t('addEvent.simple.once');
    }
  })();
  /** "Every day, from Nov 3" / "Every week, from Nov 3, until Mar 31, 2027". */
  const whenSummaryText = !recipientStartDate
    ? repeatText
    : [
        t('editMedication.whenFrom', { when: repeatText, date: shortDate(recipientStartDate) }),
        repeatsAtAll && recipientRepeatEnd
          ? t('editMedication.whenUntil', {
              date: formatDateForDisplay(recipientRepeatEnd, { month: 'short', day: 'numeric', year: 'numeric' }, language),
            })
          : null,
      ]
        .filter(Boolean)
        .join(', ');
  if (
    foldedEdit &&
    whenInitialRef.current === null &&
    !!timezone &&
    !!scheduleSource &&
    !!recipientStartDate &&
    !recurrenceTouched.current &&
    !datesTouched.current
  ) {
    whenInitialRef.current = whenSummaryText;
  }
  const whenInitial = whenInitialRef.current;
  const whenChanged = whenInitial !== null && whenSummaryText !== whenInitial;

  const storedOwnClock = (scheduleSource?.scheduled_time ?? '').slice(0, 5);
  const keptOthers = timesFacts ? timesFacts.others.filter((o) => !pendingTimes.discontinue.includes(o.rootId)) : [];
  const stoppingOthers = timesFacts
    ? timesFacts.others.filter((o) => pendingTimes.discontinue.includes(o.rootId))
    : [];
  /** "Editing 8:00 AM", "Also 12:00 PM, 9:00 PM (new)", then "6:00 PM discontinues when you save" per pending stop. */
  const timesSummaryLines = [
    recipientClock ? t('editMedication.editingTime', { time: clockText(recipientClock) }) : t('editMedication.noTimeYet'),
    ...(keptOthers.length + pendingTimes.adds.length > 0
      ? [
          t('editMedication.alsoTimes', {
            times: [
              ...keptOthers.map((o) => ({ clock: o.clock, text: clockText(o.clock) })),
              ...pendingTimes.adds.map((a) => ({ clock: a, text: `${clockText(a)} ${t('editMedication.newSuffix')}` })),
            ]
              .sort((a, b) => (a.clock < b.clock ? -1 : 1))
              .map((x) => x.text)
              .join(', '),
          }),
        ]
      : []),
    ...stoppingOthers.map((o) => t('editMedication.discontinuesOnSaveTime', { time: clockText(o.clock) })),
  ];
  const timesChanged =
    foldedEdit && ((!!storedOwnClock && recipientClock !== '' && recipientClock !== storedOwnClock) || hasPendingTimes(pendingTimes));
  /** Analytics (a count): the opened time moved, plus each pending discontinue and new time. */
  const editTimeChanges =
    (storedOwnClock && recipientClock && recipientClock !== storedOwnClock ? 1 : 0) +
    pendingTimes.discontinue.length +
    pendingTimes.adds.length;
  const timesWasText = storedOwnClock
    ? [storedOwnClock, ...(timesFacts?.others.map((o) => o.clock) ?? [])]
        .sort()
        .map(clockText)
        .join(', ')
    : null;
  /** A row with an error in it does not fold (its message would be hidden). */
  const whenHasError = !!(errors.scheduled_date || errors.recurrence_end_date || errors.recurrence_rule || errors[RECURRENCE_DAYS_ID]);
  const timesHasError = !!timeErrorText;
  function toggleEditRow(section: 'when' | 'times'): void {
    const open = section === 'when' ? whenOpen : timesOpen;
    if (open && (section === 'when' ? whenHasError : timesHasError)) return;
    if (!open) Analytics.medicationEditSectionExpanded({ section });
    if (section === 'when') setWhenOpen(!open);
    else setTimesOpen(!open);
  }
  function changeEditTime(next: string): void {
    if (next && timesFacts && clockInUse(timesFacts, pendingTimes, recipientClock, next, { ignoreOwn: true })) {
      setTimesDuplicate(clockText(next));
      return;
    }
    setTimesDuplicate(null);
    chooseRecipientTime(next);
  }
  function addEditTime(clock: string): void {
    if (!timesFacts) return;
    const result = addTime(timesFacts, pendingTimes, recipientClock, clock);
    if (result.kind === 'duplicate') {
      setTimesDuplicate(clockText(clock));
      return;
    }
    setTimesDuplicate(null);
    if (result.kind === 'full') return;
    setPendingTimes(result.pending);
  }
  function undoEditDiscontinue(rootId: string): void {
    const row = timesFacts?.others.find((o) => o.rootId === rootId);
    // The opened time was moved onto this one meanwhile: two times at one clock are refused.
    if (row && row.clock === recipientClock) {
      setTimesDuplicate(clockText(row.clock));
      return;
    }
    setTimesDuplicate(null);
    setPendingTimes((prev) => ({ ...prev, discontinue: prev.discontinue.filter((id) => id !== rootId) }));
  }
  const editMedLabel = (() => {
    const name = (event?.medication_name || event?.title || '').trim();
    const dose = (event?.medication_dosage ?? '').trim();
    return dose ? `${name} ${dose}` : name;
  })();
  const editTimesBody = (
    <>
      <MedicationTimesEditor
        ownClock={recipientClock}
        facts={timesFacts}
        factsPending={medicationRosterPending}
        pending={pendingTimes}
        dose={dosage}
        label={editMedLabel}
        hourCycle={hourCycle}
        duplicateTime={timesDuplicate}
        timeError={timeErrorText}
        describedBy={
          [timeErrorText ? 'scheduled_time-error' : '', zoneCaption ? 'time-zone-caption' : '']
            .filter(Boolean)
            .join(' ') || undefined
        }
        disabled={isPending}
        onChangeOwnTime={changeEditTime}
        onDiscontinue={(rootId) =>
          setPendingTimes((prev) =>
            prev.discontinue.includes(rootId) ? prev : { ...prev, discontinue: [...prev.discontinue, rootId] }
          )
        }
        onUndo={undoEditDiscontinue}
        onAdd={addEditTime}
        onRemoveAdd={(clock) => setPendingTimes((prev) => ({ ...prev, adds: prev.adds.filter((a) => a !== clock) }))}
      />
      {timeErrorText && (
        <p id="scheduled_time-error" role="alert" className={INPUT_ERROR}>
          <Icon name="alert-circle-outline" size="inline" />
          {timeErrorText}
        </p>
      )}
      <DoseQuietHoursNote
        applies={isMedication && notificationsEnabled && reminderAtDue}
        dateStr={dateStr}
        timeStr={timeStr}
        heldInstant={heldInstant}
        members={members}
        ownerId={circle?.owner_id}
      />
      {zoneCaptionLine}
    </>
  );
  /** "Changes here are for 8:00 AM. If you change the name, ... you choose on Save ..." */
  const editTimesIntro =
    foldedEdit && timesFacts && timesFacts.others.length > 0 && storedOwnClock ? (
      <Text variant="caption" as="p" className="m-0" data-testid="edit-times-intro">
        {t('editMedication.subtitle', { time: clockText(storedOwnClock) })}
      </Text>
    ) : null;

  const simpleMedicationFields = (
    <div className="flex flex-col gap-6" data-testid="simple-medication-form" data-large-text={largeText}>
      {editTimesIntro}
      <section
        aria-labelledby="sf-what"
        className="flex flex-col gap-3"
        onBlur={() => {
          if (title.trim()) completeStep('what');
        }}
      >
        {/* 1.4.2 (owner): the first-run step is 1:1 the regular Add medication form, so it shows the
            same "What is it?" heading (mobile's first-run form does too); only the dialog's header copy
            ("{NAME}'S FIRST MED" / "What does {name} take?") differs. */}
        {sectionHeading('sf-what', t('addEvent.simple.whatIsIt'))}
        <div {...tipTargetProps('med_name', { field: true })}>
        <DrugAutocomplete
          id={titleFieldId}
          label={t('addEvent.fields.medicationName')}
          required
          value={title}
          maxLength={MEDICATION_FIELD_LIMITS.name}
          error={errors[titleFieldId] ?? errors.title ?? missingErrorFor('title')}
          placeholder={t('addEvent.placeholders.medicationName')}
          selectedDrug={selectedDrug}
          onSelectDrug={(drug) => {
            if (drug) usedAsTypedRef.current = false;
            setSelectedDrug(drug);
          }}
          onUseAsTyped={() => {
            usedAsTypedRef.current = true;
          }}
          onChange={(next) => {
            usedAsTypedRef.current = false;
            setTitle(next);
            clearError(titleFieldId, 'title');
          }}
        />
        </div>
        {/* The dose on its own full-width line under the name (long drug names, owner 2026-11-10). */}
        <TextField
          id="medication_dosage"
          label={t('addEvent.fields.dosage')}
          value={dosage}
          maxLength={MEDICATION_FIELD_LIMITS.dosage}
          error={errors.medication_dosage}
          placeholder={t('addEvent.placeholders.dosage')}
          onChange={(e) => {
            setDosage(e.target.value);
            clearError('medication_dosage');
          }}
        />
      </section>

      {foldedEdit ? (
        <>
          <EditSummaryRow
            testId="edit-when"
            icon="calendar-outline"
            title={t('addEvent.simple.when')}
            // A changed When row says whose it is: repeat, end and start are never copied to the other times.
            lines={[
              whenSummaryText,
              ...(whenChanged && timesFacts && timesFacts.others.length > 0 && storedOwnClock
                ? [t('editMedication.forTimeOnly', { time: clockText(storedOwnClock) })]
                : []),
            ]}
            changed={whenChanged}
            was={whenInitial}
            expanded={whenOpen}
            panelId="edit-when-panel"
            onPress={() => toggleEditRow('when')}
          >
            {medWhenBody}
          </EditSummaryRow>
          <EditSummaryRow
            testId="edit-times"
            icon="time-outline"
            title={t('addEvent.simple.whatTime')}
            lines={timesSummaryLines}
            // Bold only when other lines ("Also ...", a pending stop) need telling apart from it (owner 12-09).
            leadStrong={timesSummaryLines.length > 1}
            changed={timesChanged}
            was={timesWasText}
            expanded={timesOpen}
            panelId="edit-times-panel"
            onPress={() => toggleEditRow('times')}
            tipTarget="med_time"
          >
            {editTimesBody}
          </EditSummaryRow>
        </>
      ) : (
        <>
      <section aria-labelledby="sf-when" className="flex flex-col gap-3">
        {sectionHeading('sf-when', t('addEvent.simple.when'), true)}
        {medWhenBody}
      </section>

      {!isAsNeeded && (
        <section aria-labelledby="sf-what-time" className="flex flex-col gap-3">
          {/* Design B: the hint sits 3px under the question (the section's gap follows it). */}
          <div>
            {sectionHeading('sf-what-time', t('addEvent.simple.whatTime'))}
            {doseTimesHint && (
              <p id="time-chips-hint" data-testid="dose-times-hint" className="m-0 mt-[3px] text-sm leading-[21px] text-ink-3">
                {doseTimesHint}
              </p>
            )}
          </div>
          <div {...tipTargetProps('med_time')}>
          <TimeChips
            id="time-chips"
            values={doseRecipientTimes}
            hourCycle={hourCycle}
            multiple={!isEditing}
            full={doseTimesFull}
            describedBy={
              [
                doseTimesHint ? 'time-chips-hint' : '',
                timeErrorText ? 'scheduled_time-error' : '',
                zoneCaption ? 'time-zone-caption' : '',
              ]
                .filter(Boolean)
                .join(' ') || undefined
            }
            onToggle={toggleDoseChip}
            onChangeCustom={changeDoseTime}
            onRemoveCustom={removeDose}
            heldValue={shownDuplicate ?? undefined}
            other={
              <PickerTile
                kind="time"
                inputId="scheduled_time"
                inputLabel={t('addEvent.simple.otherTime')}
                testId="time-chip-other"
                value={otherTimeValue}
                disabled={doseTimesFull}
                onOpen={openOtherTime}
                onChange={chooseOtherTime}
                className={`${choiceTileClass(false)}${doseTimesFull ? ' cursor-default opacity-50' : ' cursor-pointer'}`}
              >
                <span className={CHOICE_TILE_LABEL}>{t('addEvent.simple.otherEllipsis')}</span>
                {/* An empty second line: "Other…" is as tall as the two-line chips at every text size. */}
                <span aria-hidden="true" className={`${choiceTileSubClass(false)} invisible`}>
                  {' '}
                </span>
              </PickerTile>
            }
          />
          </div>
          {timeErrorText && (
            <p id="scheduled_time-error" role="alert" className={INPUT_ERROR}>
              <Icon name="alert-circle-outline" size="inline" />
              {timeErrorText}
            </p>
          )}
          {windowTimeHint}
          <DoseSummaryLine
            text={doseSummaryText}
            note={doseSummaryNote?.text ?? null}
            announceNote={!!doseSummaryNote?.announce}
          />
          <DoseDuplicateNote time={shownDuplicate ? clockText(shownDuplicate.time) : null} />
          <DoseQuietHoursNote
            applies={isMedication && notificationsEnabled && reminderAtDue}
            dateStr={dateStr}
            timeStr={timeStr}
            heldInstant={heldInstant}
            members={members}
            ownerId={circle?.owner_id}
          />
          {/* The extra doses' own quiet-hours notes (each is its own medication row, saved after the primary). */}
          {extraTimes.map((time, index) => (
            <div key={index} data-testid={`extra-dose-${index + 1}`} className="contents">
              <DoseQuietHoursNote
                applies={isMedication && notificationsEnabled && reminderAtDue}
                dateStr={dateStr}
                timeStr={time}
                members={members}
                ownerId={circle?.owner_id}
              />
            </div>
          ))}
          {/* ONE past-time note for all the doses, naming the times (owner 2026-11-11: it was repeated per dose). */}
          <DosePastTimeNote
            visible={pastDoseClocks.length > 0}
            times={listText(pastDoseClocks.map(clockText))}
            count={pastDoseClocks.length}
          />
          {zoneCaptionLine}
        </section>
      )}
        </>
      )}

      <div className="flex flex-col gap-3" data-testid="reminders-details-group">
      {remindersSummaryRow}
      <MoreDetailsCard
        hint={t('addEvent.simple.moreDetailsSummary')}
        open={moreOpen}
        onToggle={setMoreOpen}
      >
        {medicationExtraFields}
        {detailsBlock}
        {/* The Reminders card lives in the summary row's accordion above; an as-needed medication has none. */}
        {asNeededNoRemindersNote}
      </MoreDetailsCard>
      </div>
    </div>
  );

  // The To on the CIRCLE's clock; at or before From (on that same clock: the tiles' frame) it is the next day
  // (the save's PK21 rule). Both start at From + 30; the task's To is OPTIONAL (owner 2026-11-10): its "×"
  // clears it, and the tile then reads "No end".
  const toTileText = recipientEndClock
    ? `${clockText(recipientEndClock)}${recipientClock && recipientEndClock <= recipientClock ? ` ${t('shifts:nextDay')}` : ''}`
    : simpleKind === 'task'
      ? t('addEvent.simple.noEnd')
      : t('shifts:form.chooseTime');
  const fromToTiles = (testIdPrefix: 'appt' | 'task'): ReactElement => (
    <div className="grid grid-cols-2 gap-2" data-testid={`${testIdPrefix}-from-to`}>
      {startTimeTile(t('addEvent.simple.from'), `${testIdPrefix}-from-tile`)}
      <div className="flex min-w-0 flex-col gap-1">
        {valueTile({
          kind: 'time',
          inputId: 'endTime',
          label: t('addEvent.simple.to'),
          testId: `${testIdPrefix}-to-tile`,
          value: recipientEndClock,
          display: toTileText,
          disabled: !timeStr,
          invalid: !!errors.endTime,
          describedBy: errors.endTime ? 'endTime-error' : undefined,
          // The task's To is optional ("9:30 AM ×", × back to "No end"); the appointment's is required (no ×).
          clear: simpleKind === 'task' ? t('addEvent.simple.clearEndTime') : undefined,
          onChange: chooseRecipientEndTime,
        })}
        {fieldError('endTime', errors.endTime)}
      </div>
    </div>
  );
  const simpleAppointmentFields = (
    <div className="flex flex-col gap-6" data-testid="simple-appointment-form" data-large-text={largeText}>
      <section
        aria-labelledby="sf-what"
        className="flex flex-col gap-3"
        onBlur={() => {
          if (title.trim()) completeStep('what');
        }}
      >
        {sectionHeading('sf-what', t('addEvent.simple.whatIsIt'))}
        <div {...tipTargetProps('appt_title', { field: true })}>
        <TextField
          id={titleFieldId}
          label={t('addEvent.fields.title')}
          required
          value={title}
          maxLength={EVENT_FIELD_LIMITS.title}
          error={errors[titleFieldId] ?? errors.title ?? missingErrorFor('title')}
          placeholder={t('addEvent.placeholders.appointmentTitle')}
          onChange={(e) => {
            setTitle(e.target.value);
            clearError(titleFieldId, 'title');
          }}
        />
        </div>
        {/* At most 3, on a NEW appointment, only while the title is empty (the task form's rule). */}
        {!isEditing && title.trim() === '' && titleSuggestions.length > 0 && (
          <ChipSelect
            id="title-suggestions"
            label={t('addEvent.titleSuggestions.label')}
            options={titleSuggestions.slice(0, 3)}
            value={title}
            onChange={(next) => {
              setTitle(next ?? '');
              if (next) {
                clearError(titleFieldId, 'title');
                completeStep('what');
              }
            }}
          />
        )}
      </section>

      <section aria-labelledby="sf-when" className="flex flex-col gap-3">
        {sectionHeading('sf-when', t('addEvent.simple.when'), true)}
        {whenDateTilesFor(tipTargetProps('appt_when'))}
        {!windowMode && howOftenGrid(
          [
            { value: 'none', label: t('addEvent.simple.once') },
            { value: 'daily', label: t('addEvent.simple.everyDay') },
            { value: 'weekly', label: t('addEvent.simple.everyWeek') },
          ],
          sharedCustomRepeatOptions,
          false
        )}
      </section>

      <section aria-labelledby="sf-what-time" className="flex flex-col gap-3">
        {sectionHeading('sf-what-time', t('addEvent.simple.whatTime'))}
        {/* Window mode: a start time is required (no "Any time"), inside the shift's window. */}
        {!windowMode && timeChoice('appt-time')}
        {(windowMode || showTaskTimeField) && fromToTiles('appt')}
        {windowTimeHint}
        {zoneCaptionLine}
      </section>

      <section aria-labelledby="sf-who" className="flex flex-col gap-3">
        {sectionHeading('sf-who', t('addEvent.simple.whoIsGoing'))}
        {/* The task's "Who's doing it?" tiles: Anyone, Me (the signed-in member), then every other member. */}
        <ChipSelect
          id="assigned_to"
          label={t('addEvent.simple.whoIsGoing')}
          variant="tile"
          allowDeselect={false}
          options={taskWhoOptions}
          value={assignedTo ?? ''}
          onChange={(next) => {
            setAssignedTo(next || null);
            completeStep('who');
          }}
        />
      </section>

      <div className="flex flex-col gap-3" data-testid="reminders-details-group">
      {remindersSummaryRow}
      <MoreDetailsCard
        hint={t('addEvent.simple.apptMoreHint')}
        open={moreOpen}
        onToggle={setMoreOpen}
      >
        <DoctorField
          circleId={circleId}
          value={providerId}
          storedValue={isEditing ? storedProviderId : null}
          appliesToSeries={isRecurringEdit}
          busy={isPending}
          onChange={(id, provider) => {
            setProviderId(id);
            chooseDoctorLocation(provider);
          }}
        />
        <TextField
          id="location"
          label={t('addEvent.fields.location')}
          value={location}
          maxLength={EVENT_FIELD_LIMITS.location}
          error={errors.location}
          hint={
            locationFilledFrom
              ? t('addEvent.doctor.filledFrom', { name: locationFilledFrom })
              : undefined
          }
          placeholder={t('addEvent.placeholders.location')}
          onChange={(e) => {
            setLocation(e.target.value);
            setLocationFilledFrom(null);
            clearError('location');
          }}
        />
        {detailsBlock}
      </MoreDetailsCard>
      </div>
    </div>
  );

  // ── SIMPLE TASK FORM (owner 1.4.0, mobile parity: AddEventScreen; build 11 order) ───────────────────
  // "What needs doing? / When? / What time? / Who's doing it? / Reminders / More details". Every day it names is
  // the RECIPIENT's (the Starts and Repeats until tiles), and its time is on the recipient's clock (the At tile),
  // so nothing on it is in the viewer's frame except the zone caption. Same state and payload as the full form
  // (AddEventModal.taskPayloadEquality pins it).
  const taskHowOftenValue = ['none', 'daily', 'weekly'].includes(recurrence) ? recurrence : null;
  // The rarer rules live behind "Custom…" (shift form parity); the panel is open while one is the answer.
  const taskCustomOptions = [
    { value: 'every_other_day', label: t('addEvent.simple.everyOtherDay') },
    { value: 'cycle', label: t('addEvent.simple.daysOnOff') },
    { value: 'days_of_week', label: t('addEvent.simple.someDays') },
    { value: 'monthly', label: t('addEvent.simple.monthly') },
    { value: 'yearly', label: t('addEvent.simple.yearly') },
  ];
  const taskCustomSelected = taskCustomOptions.some((o) => o.value === recurrence);
  const taskCustomShown = taskCustomOpen || taskCustomSelected;
  const pickTaskRepeat = (next: string | null): void => {
    if (!next) return;
    chooseRecurrence(next as RecurrenceChoice);
    completeStep('how_often');
  };
  const simpleTaskFields = (
    <div className="flex flex-col gap-6" data-testid="simple-task-form">
      <section
        aria-labelledby="sf-what"
        className="flex flex-col gap-3"
        onBlur={() => {
          if (title.trim()) completeStep('what');
        }}
      >
        {sectionHeading('sf-what', t('addEvent.simple.whatNeedsDoing'))}
        <div {...tipTargetProps('task_title', { field: true })}>
        <TextField
          id={titleFieldId}
          label={t('addEvent.fields.title')}
          required
          value={title}
          maxLength={EVENT_FIELD_LIMITS.title}
          error={errors[titleFieldId] ?? errors.title ?? missingErrorFor('title')}
          placeholder={t('addEvent.placeholders.taskTitle')}
          onChange={(e) => {
            setTitle(e.target.value);
            clearError(titleFieldId, 'title');
          }}
        />
        </div>
        {!isEditing && title.trim() === '' && titleSuggestions.length > 0 && (
          <ChipSelect
            id="title-suggestions"
            label={t('addEvent.titleSuggestions.label')}
            options={titleSuggestions.slice(0, 3)}
            value={title}
            onChange={(next) => {
              setTitle(next ?? '');
              if (next) {
                clearError(titleFieldId, 'title');
                completeStep('what');
              }
            }}
          />
        )}
      </section>

      <section aria-labelledby="sf-when" className="flex flex-col gap-3">
        {sectionHeading('sf-when', t('addEvent.simple.when'), true)}
        {whenDateTilesFor(tipTargetProps('task_when'))}
        <div className="grid grid-cols-2 gap-2 [&_[role=radio]]:w-full [&>button]:w-full">
          <ChipSelect
            id="how-often"
            label={t('addEvent.simple.howOften')}
            variant="tile"
            contents
            allowDeselect={false}
            options={[
              { value: 'none', label: t('addEvent.simple.once') },
              { value: 'daily', label: t('addEvent.simple.everyDay') },
              { value: 'weekly', label: t('addEvent.simple.everyWeek') },
            ]}
            value={taskCustomSelected || unshownRuleLabel ? null : taskHowOftenValue}
            onChange={(next) => {
              pickTaskRepeat(next);
              if (next) setTaskCustomOpen(false);
            }}
          />
          <ChoiceTileButton
            testId="task-repeat-custom"
            label={t('addEvent.simple.custom')}
            selected={taskCustomSelected}
            expanded={taskCustomShown}
            onClick={() => {
              // While a custom rule is the answer the options stay open (the choice lives there).
              if (taskCustomSelected) return;
              setTaskCustomOpen(!taskCustomOpen);
            }}
          />
        </div>
        {taskCustomShown && (
          <Card
            variant="outlined"
            padding="none"
            className="flex flex-col gap-2 p-3"
            data-testid="task-repeat-custom-panel"
          >
            <Eyebrow id="sf-task-repeat-custom">{t('addEvent.simple.customHeading')}</Eyebrow>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 [&_[role=radio]]:w-full">
              <ChipSelect
                id="how-often-custom"
                label={t('addEvent.simple.customHeading')}
                variant="tile"
                contents
                allowDeselect={false}
                options={taskCustomOptions}
                value={taskCustomSelected ? recurrence : null}
                onChange={pickTaskRepeat}
              />
            </div>
          </Card>
        )}
        {/* A rule nothing names (a legacy custom:N) lights nothing and is named here. */}
        {(unshownRuleLabel || (taskHowOftenValue === null && !taskCustomSelected)) && (
          <Text variant="caption" data-testid="how-often-summary">
            {unshownRuleLabel ?? recurrenceOptions.find((o) => o.value === recurrence)?.label}
          </Text>
        )}
        {daysBlock}
        {cycleBlock}
      </section>

      <section aria-labelledby="sf-what-time" className="flex flex-col gap-3">
        {sectionHeading('sf-what-time', t('addEvent.simple.whatTime'))}
        {timeChoice('task-time')}
        {showTaskTimeField && fromToTiles('task')}
        {zoneCaptionLine}
      </section>

      <section aria-labelledby="sf-who" className="flex flex-col gap-3">
        {sectionHeading('sf-who', t('addEvent.simple.whoDoingIt'))}
        <ChipSelect
          id="assigned_to"
          label={t('addEvent.simple.whoDoingIt')}
          variant="tile"
          allowDeselect={false}
          options={taskWhoOptions}
          value={assignedTo ?? ''}
          onChange={(next) => {
            setAssignedTo(next || null);
            completeStep('who');
          }}
        />
      </section>

      <div className="flex flex-col gap-3" data-testid="reminders-details-group">
      {remindersSummaryRow}
      <MoreDetailsCard
        hint={t('addEvent.simple.taskMoreHint')}
        open={moreOpen}
        onToggle={setMoreOpen}
      >
        {detailsBlock}
      </MoreDetailsCard>
      </div>
    </div>
  );

  // ── SHIFT MODE of the task form (1.4.3) ────────────────────────────────────────────────────────────────
  // The same form, narrowed: a shift chip, the date locked to the shift day, the shift's repeat, a REQUIRED
  // time inside the window (no "Any time"), the shift's coverer instead of an assignee picker, then reminders
  // and More details as on any task. Same state, same tiles; the save is `handleShiftSubmit`.
  let shiftTaskFields: ReactElement | null = null;
  if (shiftMode) {
    const windowEnd = shiftEnd(shiftMode.scheduledDate, shiftMode.startTime, shiftMode.durationMinutes);
    const shiftDayText = dayText(shiftMode.scheduledDate);
    const owner =
      shiftMode.coverer === 'open'
        ? t('shifts:tasks.editor.ownerOpen')
        : t('shifts:tasks.editor.ownerNow', {
            // The viewer is "You"; someone else is their first name, or "Someone" when none is known.
            name:
              shiftMode.coverer === 'me' ? t('shifts:you') : shiftMode.covererName || t('shifts:someone'),
          });
    shiftTaskFields = (
      <div className="flex flex-col gap-6" data-testid="simple-task-form" data-shift-mode="true">
        <p
          className="m-0 break-words rounded-xl bg-bg-2 px-3 py-2 text-base font-medium text-ink"
          data-testid="shift-task-chip"
        >
          {t('shifts:tasks.editor.onShift', { shift: shiftMode.title })}
        </p>
        <section
          aria-labelledby="sf-what"
          className="flex flex-col gap-3"
          onBlur={() => {
            if (title.trim()) completeStep('what');
          }}
        >
          {sectionHeading('sf-what', t('addEvent.simple.whatNeedsDoing'))}
          <TextField
            id={titleFieldId}
            label={t('addEvent.fields.title')}
            required
            value={title}
            maxLength={EVENT_FIELD_LIMITS.title}
            error={errors[titleFieldId] ?? errors.title ?? missingErrorFor('title')}
            placeholder={t('addEvent.placeholders.taskTitle')}
            onChange={(e) => {
              setTitle(e.target.value);
              clearError(titleFieldId, 'title');
            }}
          />
          {!isEditing && title.trim() === '' && titleSuggestions.length > 0 && (
            <ChipSelect
              id="title-suggestions"
              label={t('addEvent.titleSuggestions.label')}
              options={titleSuggestions.slice(0, 3)}
              value={title}
              onChange={(next) => {
                setTitle(next ?? '');
                if (next) {
                  clearError(titleFieldId, 'title');
                  completeStep('what');
                }
              }}
            />
          )}
        </section>

        <section aria-labelledby="sf-when" className="flex flex-col gap-3">
          {sectionHeading('sf-when', t('addEvent.simple.when'))}
          <div
            // card-shell-ok: read-only value tile matching the "When" tiles, not a card
            className="flex min-w-0 flex-col gap-1 rounded-xl border border-line bg-bg-2 px-3 py-2"
            data-testid="shift-task-locked-day"
          >
            <span className={VALUE_TILE_LABEL}>{t('addEvent.simple.starts')}</span>
            {/* Just the date: the chip above names the shift. */}
            <span className="text-base font-medium text-ink">{shiftDayText}</span>
          </div>
          {isEditing ? (
            <Text variant="caption" data-testid="shift-task-repeat-locked">
              {isRecurringEdit
                ? t('shifts:tasks.editor.repeatLocked', { shift: shiftMode.title })
                : t('shifts:tasks.form.onlyDate', { date: shiftDayText })}
            </Text>
          ) : shiftMode.repeating ? (
            // An add is "this day only": no repeat choice (1.4.3 owner decision).
            <Text variant="caption" data-testid="shift-task-only-day">
              {t('shifts:tasks.form.onlyDate', { date: shiftDayText })}
            </Text>
          ) : (
            <Text variant="caption" data-testid="shift-task-form-explain">
              {t('shifts:tasks.form.explainOnce')}
            </Text>
          )}
        </section>

        <section aria-labelledby="sf-what-time" className="flex flex-col gap-3">
          {sectionHeading('sf-what-time', t('addEvent.simple.whatTime'), true)}
          {fromToTiles('task')}
          <Text variant="caption" data-testid="shift-task-time-hint">
            {shiftHoursHint(clockText(shiftMode.startTime), clockText(windowEnd.time))}
          </Text>
          {zoneCaptionLine}
        </section>

        <section aria-labelledby="sf-who" className="flex flex-col gap-1">
          {sectionHeading('sf-who', t('addEvent.simple.whoDoingIt'))}
          <p className="m-0 text-base font-medium text-ink" data-testid="shift-task-owner">
            {t('shifts:tasks.editor.owner')}
          </p>
          <Text variant="caption" data-testid="shift-task-owner-now">
            {owner}
          </Text>
        </section>

        <div className="flex flex-col gap-3" data-testid="reminders-details-group">
        {remindersSummaryRow}
        <MoreDetailsCard
          hint={t('addEvent.simple.taskMoreHint')}
          open={moreOpen}
          onToggle={setMoreOpen}
        >
          {detailsBlock}
        </MoreDetailsCard>
        </div>
        <ShiftInlineError message={shiftSaveError} />
      </div>
    );
  }

  const simpleFields =
    simpleKind === 'medication'
      ? simpleMedicationFields
      : simpleKind === 'task'
        ? (shiftTaskFields ?? simpleTaskFields)
        : simpleAppointmentFields;


  const secondaryButtons = (
    <>
      {isEditing && simpleKind === 'task' && (
        <Button
          variant="dangerOutline"
          onClick={() => setConfirmDelete(true)}
          disabled={isPending}
          offlineKind="change"
          data-testid="add-event-delete"
          className="mr-auto"
        >
          {shiftMode ? t('shifts:tasks.editor.deleteTask') : t('deleteTask.title')}
        </Button>
      )}
      {showSeriesEditNote && (
        <Text
          variant="caption"
          id="series-edit-note"
          data-testid="series-edit-note"
          className="mr-auto self-center"
        >
          {seriesEditNoteText}
        </Text>
      )}
      {/* REQUIRED first run: no Skip / Back / Cancel at all (the run cannot end without a first item). */}
      {firstRunMode && firstRunRequired ? null : (
        <Button
          variant="secondary"
          onClick={leaveGuard.requestClose}
          disabled={isPending}
          data-testid={firstRunMode ? 'first-run-skip' : undefined}
        >
          {firstRunMode ? t('addEvent.firstRun.skip') : t('common:cancel')}
        </Button>
      )}
    </>
  );

  return (
    <>
    <Modal
      title={
        isEditing
          ? simpleKind === 'medication'
            ? t('addEvent.simple.editMedication')
            : simpleKind === 'appointment'
              ? t('addEvent.simple.editAppointment')
              : simpleKind === 'task'
                ? t('addEvent.simple.edit.task')
                : t('addEvent.editTitle')
          : simpleKind === 'medication'
            ? t('addEvent.simple.newMedication')
            : simpleKind === 'appointment'
              ? t('addEvent.simple.newAppointment')
              : simpleKind === 'task'
                ? t('addEvent.simple.new.task')
                : t('addEvent.newTitle')
      }
      hideTitle={firstRun}
      onClose={firstRunMode ? requestDismiss : leaveGuard.requestClose}
      closeLabel={t('addEvent.close')}
      size="lg"
      // First run is onboarding, not a pop-up (owner 2026-12-01): its own opaque screen, wider column,
      // nothing of Today behind it. Mobile's reference is the full-screen form. Every other add / edit
      // stays the ordinary dialog.
      presentation={firstRunMode ? 'screen' : 'dialog'}
      closeOnBackdropClick={false}
      hideClose={firstRunMode && firstRunRequired}
      headerAction={firstRunMode && firstRunRequired ? firstRunHeaderAction : undefined}
      initialFocusRef={firstRunMode ? nameFocus : undefined}
      // The long add / edit form pins Save alone on a narrow screen; the first-run typing page pins nothing.
      secondaryAction={firstRunMode ? undefined : secondaryButtons}
      footer={
        <>
          {firstRunMode && secondaryButtons}
          {/* Save is always the solid primary button. With a required field
              missing a press does not save: it cancels the submit, focuses the
              field and shows its inline error (`focusMissingField`). It is
              truly `disabled` only while the zone / series root is still
              loading (nothing to point at), and `loading` (save in flight)
              disables it as before. */}
          <Button
            type="submit"
            offlineKind="save"
            form="add-event-form"
            loading={isPending}
            disabled={setupBlocked}
            onClick={
              !requiredFilled
                ? (event) => {
                    event.preventDefault();
                    focusMissingField();
                  }
                : undefined
            }
            data-testid="add-event-save"
            // Same 1.5px edge as the secondary beside it (transparent), so the pair is one height.
            className="border-[1.5px] border-transparent"
          >
            {isEditing
              ? t('addEvent.saveChanges')
              : simpleKind === 'medication'
                ? t('addEvent.simple.addMedication')
                : simpleKind === 'appointment'
                  ? t('addEvent.simple.addAppointment')
                  : simpleKind === 'task'
                    ? t('addEvent.simple.addTask')
                    : t('addEvent.create')}
          </Button>
          {/* REQUIRED first run: one short reassurance, directly above the pinned Save (it is the LAST child, so the
              footer's wrap-reverse / column-reverse puts it on the row above the buttons). */}
          {firstRunMode && firstRunRequired ? (
            <Text
              variant="caption"
              as="p"
              className="m-0 w-full text-center"
              data-testid="first-run-required-hint"
            >
              {t('addEvent.firstRun.requiredHint')}
            </Text>
          ) : null}
        </>
      }
    >
      <form
        id="add-event-form"
        onSubmit={guardedSubmit}
        className="flex flex-col gap-4"
        noValidate
        aria-describedby={showSeriesEditNote ? 'series-edit-note' : undefined}
      >
        {typeSwitch && (
          <div data-first-run-type-switch>
          <SegmentedControl
            label={t('circles:firstRun.who.itemType')}
            value={simpleKind}
            focusOnMount={typeSwitch.focusOnMount}
            options={[
              { value: 'medication', label: t('eventTypes.medication') },
              { value: 'appointment', label: t('eventTypes.appointment') },
              { value: 'task', label: t('eventTypes.task') },
            ]}
            onChange={(next) => typeSwitch.onChange(next as FormKind)}
          />
          </div>
        )}
        {/* "Want tips as you go?": only on the REQUIRED first-run form, only in `ask` mode until answered. */}
        {/* "Replay page tips" (mode `on`, inside the server window): this form's guide again, from tip 1. Not on the first run. */}
        {!firstRun && !shiftMode ? <TipsReplayButton surface="form" guide={tipGuideId} className="self-start" /> : null}
        {firstRun && (
          <header className="flex flex-col gap-1.5" data-testid="first-run-form-heading">
            <Eyebrow>
              {circle?.is_self_care
                ? t('addEvent.firstRun.eyebrowSelf')
                : t('addEvent.firstRun.eyebrow', {
                    name: (circle?.recipient_name ?? '').toLocaleUpperCase(i18n.language),
                  })}
            </Eyebrow>
            <Text variant="h2" as="h3">
              {circle?.is_self_care
                ? t('addEvent.firstRun.titleSelf')
                : t('addEvent.firstRun.title', { name: circle?.recipient_name ?? '' })}
            </Text>
          </header>
        )}
        {simpleFields}
      </form>
    </Modal>

    {shiftMode && !isEditing && <ShiftAddBridge circleId={circleId} mutationRef={shiftAddRef} />}

    {confirmDelete && event && (
      <DeleteEventDialog
        circleId={circleId}
        event={event}
        surface={null}
        deletedMessage={shiftMode ? t('shifts:tasks.editor.deleted') : undefined}
        onClose={() => setConfirmDelete(false)}
        onDeleted={(scope) => {
          if (shiftMode) {
            Analytics.shiftTaskDeleted({
              scope: scope === 'single' ? 'occurrence' : scope,
              surface: 'editor',
            });
          }
          savedRef.current = true;
          if (onDeleted) onDeleted();
          else onClose();
        }}
      />
    )}

    {leaveGuard.prompt}

    {confirmDiscard && (
      <ConfirmDialog
        title={t('addEvent.firstRun.discard.title')}
        message={t('addEvent.firstRun.discard.message')}
        confirmLabel={t('addEvent.firstRun.discard.confirm')}
        cancelLabel={t('addEvent.firstRun.discard.keep')}
        destructive
        onConfirm={() => {
          setConfirmDiscard(false);
          // REQUIRED run: discarding starts the form over on the default tab; it does not leave the run.
          if (firstRunRequired) {
            onFirstRunRequiredReset?.();
            return;
          }
          handleClose();
        }}
        onCancel={() => setConfirmDiscard(false)}
      />
    )}

    {/* "How notifications work" — a sibling of the form's Modal, not a child of
        it, exactly as the past-time confirm below is. */}
    {showHowItWorks && (
      <NotificationInfoModal
        isMedication={isMedication}
        isSelfCare={isSelfCare}
        onClose={() => setShowHowItWorks(false)}
      />
    )}

    {/* The other linked times could not be read: Try again, or save only this time. Closing goes back to the form. */}
    {linkedUnchecked && (
      <ConfirmDialog
        offlineKind="save"
        title={t('linkedEdit.uncheckedTitle')}
        message={t('linkedEdit.uncheckedMessage', {
          name: (event?.medication_name || event?.title || '').trim(),
        })}
        confirmLabel={t('linkedEdit.uncheckedRetry')}
        cancelLabel={t('linkedEdit.uncheckedOnlyThis')}
        closeLabel={t('common:cancel')}
        closeAsText
        choice
        loading={isPending}
        onConfirm={() => {
          const { data, withExtraDoses } = linkedUnchecked;
          setLinkedUnchecked(null);
          Analytics.medicationLinkedUnchecked({ choice: 'retry' });
          return saveOrAsk(data, withExtraDoses);
        }}
        onCancel={() => {
          const { data, withExtraDoses } = linkedUnchecked;
          setLinkedUnchecked(null);
          Analytics.medicationLinkedUnchecked({ choice: 'one' });
          void persist(data, withExtraDoses);
        }}
        onDismiss={() => {
          Analytics.medicationLinkedUnchecked({ choice: 'dismissed' });
          setLinkedUnchecked(null);
        }}
      />
    )}

    {/* "Ibuprofen is also taken at 12:00 PM": both / only this one. Closing it goes back to the form, unsaved. */}
    {linkedAsk && (
      <ConfirmDialog
        offlineKind="save"
        title={linkedSheetTitle(t, linkedAsk.question)}
        message={linkedQuestionBody(linkedAsk)}
        confirmLabel={
          linkedAsk.question.others.length === 1
            ? t('linkedEdit.both')
            : t('linkedEdit.all', { total: linkedAsk.question.others.length + 1 })
        }
        cancelLabel={t('linkedEdit.only', {
          time: linkedAsk.question.own.time
            ? formatDoseClock(linkedAsk.question.own.time, hourCycle)
            : linkedAsk.question.name,
        })}
        closeLabel={t('common:cancel')}
        closeAsText
        choice
        loading={isPending}
        onConfirm={() => {
          const { data, question, times } = linkedAsk;
          setLinkedAsk(null);
          Analytics.medicationLinkedChoice({
            action: 'edit',
            choice: 'all',
            total: question.others.length + 1,
            doseDiffers: question.doseDiffers,
            timeChanges: editTimeChanges,
          });
          return persist(data, false, question, times);
        }}
        onCancel={() => {
          const { data, question, times } = linkedAsk;
          setLinkedAsk(null);
          Analytics.medicationLinkedChoice({
            action: 'edit',
            choice: 'one',
            total: question.others.length + 1,
            doseDiffers: question.doseDiffers,
            timeChanges: editTimeChanges,
          });
          void persist(data, false, null, times, { anchorDate: linkedAsk.anchorDate });
        }}
        onDismiss={() => {
          Analytics.medicationLinkedChoice({
            action: 'edit',
            choice: 'dismissed',
            total: linkedAsk.question.others.length + 1,
            doseDiffers: linkedAsk.question.doseDiffers,
            timeChanges: editTimeChanges,
          });
          setLinkedAsk(null);
        }}
      />
    )}

    {/* Repeat from the first dose? (BUG 4): a one-time medication with a past first day is made to repeat. */}
    {pendingOneOffRepeat && (
      <ConfirmDialog
        offlineKind="save"
        title={t('addEvent.alerts.oneOffRepeatTitle')}
        message={t('addEvent.alerts.oneOffRepeatMessage', {
          date: formatDateForDisplay(pendingOneOffRepeat.firstDay, { month: 'short', day: 'numeric', year: 'numeric' }, language),
        })}
        confirmLabel={t('addEvent.alerts.oneOffRepeatConfirm', {
          date: formatDateForDisplay(pendingOneOffRepeat.firstDay, { month: 'short', day: 'numeric', year: 'numeric' }, language),
        })}
        cancelLabel={t('common:cancel')}
        onConfirm={() => {
          const { data, withExtraDoses, bucket } = pendingOneOffRepeat;
          setPendingOneOffRepeat(null);
          Analytics.medicationPastOneOffRepeatAnswered({ choice: 'confirmed', daysSince: bucket });
          // RETURNED so the dialog's submit guard covers the whole save (same as the past-time confirm).
          return saveOrAsk(data, withExtraDoses);
        }}
        onCancel={() => {
          Analytics.medicationPastOneOffRepeatAnswered({ choice: 'cancelled', daysSince: pendingOneOffRepeat.bucket });
          setPendingOneOffRepeat(null);
        }}
      />
    )}

    {/* Past-time notice — non-blocking: Continue saves anyway (parity with
        mobile's lightweight confirm), Cancel returns to the form. */}
    {pendingPastTime && (
      <ConfirmDialog
        offlineKind="save"
        icon="time-outline"
        iconTone="clay"
        title={t('addEvent.alerts.pastTimeEditTitle')}
        message={t('addEvent.alerts.pastTimeEditMessage')}
        confirmLabel={t('addEvent.alerts.saveAnyway')}
        cancelLabel={t('common:cancel')}
        closeLabel={t('addEvent.alerts.closePastTime')}
        onConfirm={() => {
          const data = pendingPastTime;
          setPendingPastTime(null);
          // RETURNED, not `void`ed. `ConfirmDialog` wraps `onConfirm` in
          // `useGuardedSubmit` and awaits what comes back, so a discarded
          // promise leaves the guard covering only the tick the click landed
          // in — and Continue is a SUBMIT, with the same consequence as the
          // form's own: two medication series for one drug, each with its own
          // reminders and dose-confirmation stream (see the note on
          // `guardedSubmit`). No rejection risk to hand upwards: `persist`
          // wraps its whole body in `try`/`catch` because the mutation hooks
          // raise their own toasts, so it resolves on every path.
          return saveOrAsk(data);
        }}
        onCancel={() => {
          // A cancel, not a failure (mobile parity): the user chose not to save.
          Analytics.entryValidationBlocked('past_time_cancelled', eventType);
          setPendingPastTime(null);
        }}
      />
    )}
    </>
  );
}

type ShiftAddMutation = ReturnType<typeof useAddShiftTask>;

/**
 * Hosts `useAddShiftTask` for the form, which would otherwise call a query hook on every task / medication /
 * appointment form. Renders nothing; the form reads the mutation off the ref at save time.
 */
function ShiftAddBridge({
  circleId,
  mutationRef,
}: {
  circleId: string;
  mutationRef: { current: ShiftAddMutation | null };
}): null {
  const mutation = useAddShiftTask(circleId);
  mutationRef.current = mutation;
  return null;
}

type AbandonField = 'name' | 'dosage' | 'time' | 'repeat' | 'more_details' | 'none';

/** Record `field` in `ref` whenever `value` changes after the first render. */
function useNoteFieldChange<R extends string>(
  ref: { current: R },
  value: unknown,
  field: R
): void {
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    ref.current = field;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `value` is the trigger
  }, [value]);
}

/**
 * Why `buildPayload` refused, as an `entry_validation_blocked.reason`. The
 * first four mirror mobile's values; `invalid_field` is the Zod-schema catch-all
 * (a value too long, a malformed field, no days chosen) that mobile has no
 * reason for.
 */
function validationReason(input: {
  hasTitle: boolean;
  isMedication: boolean;
  hasTime: boolean;
  hasEndTime: boolean;
  errors: FieldErrors;
}):
  | 'missing_name'
  | 'missing_time'
  | 'missing_end_time'
  | 'end_time_after_start'
  | 'invalid_field' {
  if (!input.hasTitle) return 'missing_name';
  if (input.isMedication && input.errors.scheduled_time) return 'missing_time';
  // An appointment / task with NO time picked ("Pick a time.": first run, a shift appointment). A time
  // that IS set but refused (outside the shift) is not a missing time.
  if (!input.isMedication && !input.hasTime && input.errors.scheduled_time) return 'missing_time';
  if (!input.isMedication && input.errors.endTime) {
    return input.hasTime && !input.hasEndTime ? 'missing_end_time' : 'end_time_after_start';
  }
  return 'invalid_field';
}

/** Type-aware create-success toast key, falling back to the generic one. */
/**
 * Did the circle have NO medication before this save, according to the presence answer Today's
 * next-step card already cached (same query, same window)? A cold or unknown cache answers
 * false: an unknown never writes Today's Mark it note. Cache read only, no fetching.
 */
function circleHadNoMedication(circleId: string, today: string): boolean {
  const cached = queryClient.getQueryData<EventsPresence | null>(
    queryKeys.calendarEventsPresence(circleId, {
      start_date: addDays(today, -30),
      end_date: addDays(today, 180),
    })
  );
  return !!cached && cached.medication === false;
}

function createdToastKey(eventType: EventType): string {
  switch (eventType) {
    case 'medication':
      return 'addEvent.createdMedication';
    case 'appointment':
      return 'addEvent.createdAppointment';
    case 'task':
      return 'addEvent.createdTask';
    default:
      return 'addEvent.created';
  }
}

/** Map a recurrence choice to its i18n key under addEvent.recurrence.*. */
function recurrenceKey(choice: RecurrenceChoice): string {
  switch (choice) {
    case 'every_other_day':
      return 'everyOtherDay';
    case 'days_of_week':
      return 'daysOfWeek';
    case 'as_needed':
      return 'asNeeded';
    default:
      return choice;
  }
}
