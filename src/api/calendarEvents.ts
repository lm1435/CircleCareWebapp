import { z } from 'zod';
import { apiClient } from '@/lib/api';
import type { ScheduleAnswer, ScheduleRequestBody } from '@/utils/medicationScheduleChange';
import { isRetryableWriteFailure, newIdempotencyKey, sendIdempotentWrite } from '@/lib/idempotentWrite';
import { ENTRY_SOURCES, type EntrySource } from '@/utils/entrySource';
import { EVENT_FIELD_LIMITS, MEDICATION_FIELD_LIMITS } from '@/constants/eventFieldLimits';

// PORT of mobile/src/api/calendarEvents.ts (read-only subset needed by the web
// calendar). Verified against backend/src/routes/calendarEvents.ts:
//   GET /api/circles/:circleId/events?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD
//   → { success, data: { events: CalendarEvent[] } }
// scheduled_date (DATE) + scheduled_time (TIME) are NAIVE LOCAL values in the
// CARE RECIPIENT's timezone — never parse them as `new Date(`${date}T${time}`)`.
// The backend expands recurrences (virtual + persisted instances) — the client
// must render exactly what it receives and NEVER expand recurrences itself.

export type EventType = 'medication' | 'appointment' | 'task' | 'shift';

export type ConfirmationStatus = 'taken' | 'taken_late' | 'missed' | 'skipped';

export interface EventConfirmation {
  status: ConfirmationStatus;
  confirmed_at: string; // ISO timestamp (UTC)
  confirmed_by: string;
}

export interface EventUser {
  id: string;
  /**
   * ABSENT for a person who has left the circle: the backend then fills the
   * embed with `{ id, first_name, last_name }` only (backend
   * utils/userDisplayNames.ts), never their email. Read the name first.
   */
  email?: string | null;
  first_name: string | null;
  last_name: string | null;
}

/**
 * SHIFT TASKS (docs/plans/shift-tasks.md section 4): on GET /events, /events/:id and /tasks a task
 * that was added to a shift carries this link, resolved server-side at read time. `assigned_to` is
 * NEVER overwritten (it stays null), so read the person from `assignee`. Windows are naive local
 * `YYYY-MM-DDTHH:MM:SS` in the recipient's zone, and null when no occurrence owns the date.
 */
export type ShiftTaskStatus = 'covered' | 'open' | 'outside';

export interface ShiftTaskLink {
  /** The shift segment root the task is linked to. */
  root_id: string;
  /** The shift occurrence date (`YYYY-MM-DD`) this task row belongs to (not necessarily its own date). */
  date: string;
  title: string;
  assignee: { id: string; first_name: string | null } | null;
  status: ShiftTaskStatus;
  window_start: string | null;
  window_end: string | null;
}

export interface CalendarEvent {
  id: string;
  circle_id: string;
  event_type: EventType;
  title: string;
  description?: string | null;

  // Medication-specific
  medication_name?: string | null;
  medication_dosage?: string | null;
  quantity_remaining?: number | null;
  pills_per_day?: number | null;
  /** Refill tracking is on for this bottle (a sibling dose row reports false and points at the owner). */
  track_refills?: boolean | null;
  /** The row that owns the bottle when this is a sibling dose time. */
  refill_group_id?: string | null;
  /**
   * COMPUTED by the backend (no column): the LINK GROUP of this row's series
   * root, `COALESCE(root.refill_group_id, root.id)`. One medication = the dose
   * times added together in one form, and they share this id; medications added
   * separately never do, even at the same name and dose. Absent on a backend
   * that predates it: resolve through `getMedicationGroupId`
   * (utils/medicationGrouping.ts), never read this field directly.
   */
  medication_group_id?: string | null;

  /**
   * Discontinue / inactivate marker (medications only). `null`/undefined =
   * active; a non-null ISO timestamp (UTC) = discontinued at that instant. NOT
   * a naive care-recipient date — it's a true action instant.
   *
   * PRESENT ON CALENDAR ROWS. The Calendar GET keeps every occurrence that was
   * DUE BEFORE the discontinue instant (history is not erased) and hides only
   * the occurrences after it, so a plain windowed fetch — no
   * `includeDiscontinued` flag — CAN return rows with this set. It also arrives
   * on the medication roster (`?includeDiscontinued=true`) and on the
   * medication-status write. Never filter these rows out client-side: they keep
   * their confirmation state and render with an "Inactive" text marker.
   */
  discontinued_at?: string | null;
  /**
   * 1.4.6 (H17f): a DELETED medication's kept past day, read-only. Only on rows from a request that passed
   * `include_deleted_past` (the Calendar). Absent everywhere else.
   */
  deleted?: boolean;

  /**
   * AS-NEEDED (PRN) medication (docs/plans/prn-medications.md). True = no
   * schedule: no time, no repeat, no reminders; a person logging a dose is the
   * event. Locked after create (a PATCH that flips it answers
   * `AS_NEEDED_IMMUTABLE`). Absent/false on every scheduled row and on rows from
   * a backend that predates the feature. These rows come back ONLY from a
   * request that passes `includeAsNeeded` — their `scheduled_date` is the
   * "added on" day, never a dose day.
   */
  as_needed?: boolean;
  /** Plain optional note ("pain") — never a limit. ≤100 chars. */
  as_needed_reason?: string | null;

  /**
   * HOW THE ENTRY WAS ADDED (1.2.3): 'form' (typed), 'scan' (filled from a photo
   * of a label, mobile only) or 'voice' (dictated, mobile only). Null/absent =
   * unknown (saved before this was recorded). An occurrence of a series carries
   * the series' value. The detail views show "Added by voice" for 'voice' and
   * nothing for the rest (`EntrySourceNote`).
   */
  entry_source?: EntrySource | null;

  /**
   * APPOINTMENTS ONLY: the doctor (`care_providers.id`) the visit is with, or
   * null/absent = none (docs/plans/notes-by-doctor.md). Stored on the series ROOT:
   * an occurrence (physical or virtual) reports its root's value. The doctor may
   * since have been REMOVED (archived): resolve the name with
   * `useProviders(circleId, { includeArchived: true })` and show "(removed)".
   * Absent from a backend that predates the feature.
   */
  provider_id?: string | null;

  // Scheduling — naive local values in the care recipient's timezone
  scheduled_date: string; // YYYY-MM-DD
  scheduled_time?: string | null; // HH:MM:SS (null/undefined = all-day)
  duration_minutes?: number | null;
  location?: string | null;

  /**
   * SHIFTS ONLY (event_type 'shift', docs/plans/care-shifts.md): minutes before
   * the start the assignee is reminded — 60 | 120 | 240 | 1440, or null = off.
   * Absent on every other event type and on a backend that predates shifts.
   * A shift's `assigned_to` null means OPEN (nobody on it).
   * 1.4.2: `reminder_leads_minutes` is every lead, longest first (null = off); the legacy single value is its
   * smallest. Read through shiftUtils `shiftReminderLeads` (falls back to the legacy field).
   */
  reminder_leads_minutes?: number[] | null;
  reminder_lead_minutes?: number | null;

  // Recurrence (display only on web). recurrence_days: 0=Sun..6=Sat.
  recurrence_rule?: string | null; // 'daily' | 'every_other_day' | 'weekly' | 'custom:N'
  recurrence_days?: number[] | null;
  recurrence_end_date?: string | null;
  parent_event_id?: string | null;
  /** Read-only, never sent. True day 1 of a rotation (recipient frame); null/absent = fall back to the root's date. */
  recurrence_anchor_date?: string | null;
  /** Medication root only, read-only: the day the current repeat is measured from (YYYY-MM-DD). Absent = never changed. */
  schedule_anchor_date?: string;
  is_virtual?: boolean;

  related_event_id?: string | null;

  // Task-specific
  assigned_to?: string | null;
  /** Shift tasks only: the link to the shift occurrence (see `ShiftTaskLink`). Absent / null = a plain task. */
  shift?: ShiftTaskLink | null;
  completed_at?: string | null;
  /**
   * Who marked the task done. A user id; the embedded row is `completed_by_user`.
   *
   * ONLY the tasks endpoint embeds the user (see backend/src/routes/tasks.ts —
   * `completed_by_user:users!calendar_events_completed_by_fkey(...)`). The
   * calendar GET does not, so a task opened from the calendar has
   * `completed_at` without a name. Every reader must fall back (circle members,
   * then an unattributed label) rather than assume the embed is present.
   */
  completed_by?: string | null;
  completed_by_user?: EventUser | null;

  /**
   * The five reminder flags plus their master mute — ON THE LIST RESPONSE, not
   * detail-only. Verified in backend/src/routes/calendarEvents.ts: `listSelect`
   * names `notifications_enabled, reminder_24h, reminder_1h, reminder_30m,
   * reminder_15m, reminder_at_due`, GET /tasks selects `*`, and the virtual
   * recurring instances are built by copying these off the parent.
   *
   * DECLARED HERE BECAUSE AN EDIT REWRITES THEM ALL. AddEventModal hydrates the
   * six switches from the event it is handed and `reminderFlagsForSave` now
   * persists the selection VERBATIM, so every save writes all five back — and
   * the backend forwards each one it receives to the series parent. If the list
   * ever stopped returning them, hydration would fall through to its defaults
   * and a user who edited only the TITLE of a recurring task would silently
   * rewrite the whole series' reminder settings.
   *
   * Untyped, that regression is invisible: it produced no compile error and no
   * test failure, because the modal read them through a local `as` cast and the
   * test helper spread them onto a cast literal. Typed, dropping a column from
   * `listSelect` is a `tsc` failure at the read site instead.
   *
   * Optional, because they are absent from a payload built before the column
   * existed; each read site states its own fallback (`?? true` for the anchor
   * and the mute, both `NOT NULL DEFAULT TRUE`).
   */
  notifications_enabled?: boolean;
  reminder_at_due?: boolean;
  reminder_24h?: boolean;
  reminder_1h?: boolean;
  reminder_30m?: boolean;
  reminder_15m?: boolean;

  // UI customization
  color_hex?: string | null;

  // Embedded confirmation (medications only; null when pending)
  confirmation?: EventConfirmation | null;

  note_count?: number;

  // Metadata
  created_by?: string;
  created_at: string;
  updated_at: string;
  created_by_user?: EventUser | null;
  assigned_to_user?: EventUser | null;

  /**
   * DETAIL-ONLY, and a SIGNED url when present.
   *
   * The events list deliberately omits this field, so it is undefined on any
   * event that came from `getEvents`. It only arrives from the single-event
   * endpoint, already signed — see `getMedicationPhotoUrl`, which is the only
   * thing that should read it, precisely so the signed value never reaches the
   * React Query cache.
   */
  medication_photo_url?: string;
}

export interface GetEventsParams {
  start_date?: string; // YYYY-MM-DD in care recipient's timezone
  end_date?: string; // YYYY-MM-DD in care recipient's timezone
  event_type?: EventType;
  /**
   * Medication roster only: include the FULL set of discontinued (inactive)
   * meds in the response so the Medications page can split Active vs Inactive.
   * The calendar page must NOT pass this — without the flag the calendar still
   * receives the historical occurrences that predate each discontinue instant
   * (which is exactly what it should show), while the occurrences after it, and
   * roster rows outside the window, stay out.
   * (Mirrors mobile/src/api/calendarEvents.ts GetEventsParams.)
   */
  includeDiscontinued?: boolean;
  /**
   * Medication roster only, and only together with `includeDiscontinued`: ALSO
   * return the series ROOT rows of medications that are discontinued or whose
   * series ended (`recurrence_end_date` before recipient-today) and have NO row
   * in the window — so a med stopped more than 15 days ago stays on the roster's
   * Inactive list instead of vanishing. The backend dedupes by series, so the
   * extra rows need no client-side merge. Every other caller must leave it off
   * (docs/plans/meds-roster-ended-series.md Task 2; mirrors mobile).
   */
  includeInactiveRoots?: boolean;
  /**
   * Also return the as-needed (PRN) medication rows. The server omits them
   * unless the literal `true` is sent, so a shipped client never renders one as
   * a phantom one-time dose. The Medications roster and Home's as-needed
   * section pass it; the calendar must not.
   */
  includeAsNeeded?: boolean;
  /**
   * Care shifts. Opt-in and EXCLUSIVE: with it the response is shifts ONLY
   * (one-offs, series roots, physical children, virtual `<root>_<date>`
   * occurrences); without it a shift never appears, so every other calendar
   * read is unchanged. Only the Shifts view passes it.
   */
  includeShifts?: boolean;
  /**
   * 1.4.6 (H17f): also return a deleted medication's days BEFORE its delete day, each `deleted: true`. Sent by
   * the Calendar's window reads ONLY (never Today, Meds, widgets or reminders). Serialized as `1`.
   */
  include_deleted_past?: 1;
}

interface EventsEnvelope {
  success: boolean;
  data: { events: CalendarEvent[] };
}

export async function getEvents(
  circleId: string,
  params?: GetEventsParams
): Promise<CalendarEvent[]> {
  // Serialize explicitly: the backend checks `includeDiscontinued === 'true'`
  // (string), so send the literal 'true' ONLY when the flag is set — never
  // 'false'/undefined placeholders in the query string.
  let requestParams: Record<string, string> | undefined;
  if (params) {
    requestParams = {};
    if (params.start_date) requestParams.start_date = params.start_date;
    if (params.end_date) requestParams.end_date = params.end_date;
    if (params.event_type) requestParams.event_type = params.event_type;
    if (params.includeDiscontinued) requestParams.includeDiscontinued = 'true';
    if (params.includeInactiveRoots) requestParams.includeInactiveRoots = 'true';
    if (params.includeAsNeeded) requestParams.includeAsNeeded = 'true';
    if (params.includeShifts) requestParams.includeShifts = 'true';
    if (params.include_deleted_past) requestParams.include_deleted_past = '1';
  }
  // apiClient's response interceptor unwraps axios' response.data, so the
  // resolved value IS the `{ success, data }` envelope.
  const response = (await apiClient.get(`/circles/${circleId}/events`, {
    params: requestParams,
  })) as unknown as EventsEnvelope;
  return response.data.events;
}

/**
 * Per-type presence for a window. Each flag is exactly "GET /events for this
 * window would return >= 1 event of that type" (backend contract).
 */
export interface EventsPresence {
  medication: boolean;
  appointment: boolean;
  task: boolean;
}

interface EventsPresenceEnvelope {
  success: boolean;
  data: EventsPresence;
}

/**
 * GET /circles/:circleId/events/presence?start_date&end_date — the cheap
 * "does anything exist here?" read, instead of downloading the window's events.
 * Dates are YYYY-MM-DD in the care recipient's timezone. An OLDER backend has
 * no such route and answers 404 NOT_FOUND; this function rethrows that like any
 * other failure — `useEventsPresence` owns the fallback.
 */
export async function getEventsPresence(
  circleId: string,
  params: { start_date: string; end_date: string }
): Promise<EventsPresence> {
  const response = (await apiClient.get(`/circles/${circleId}/events/presence`, {
    params: { start_date: params.start_date, end_date: params.end_date },
  })) as unknown as EventsPresenceEnvelope;
  const data = response.data;
  return {
    medication: data?.medication === true,
    appointment: data?.appointment === true,
    task: data?.task === true,
  };
}

// ---------------------------------------------------------------------------
// Circle detail — care recipient timezone source.
// Verified in backend/src/routes/circles.ts GET /api/circles/:circleId:
//   data.circle.care_recipient_timezone =
//     care recipient's user timezone → circle owner's timezone → 'America/New_York'
// (The GET /circles LIST response does NOT include a timezone field.)
// Lives here instead of src/api/circles.ts to keep file ownership clean while
// other agents work concurrently.
// ---------------------------------------------------------------------------

export interface CircleDetail {
  id: string;
  name: string;
  recipient_name: string;
  care_recipient_timezone: string; // IANA timezone
  can_edit: boolean;
  view_only: boolean;
}

interface CircleDetailEnvelope {
  success: boolean;
  data: { circle: CircleDetail };
}

export async function getCircleDetail(circleId: string): Promise<CircleDetail> {
  const response = (await apiClient.get(`/circles/${circleId}`)) as unknown as CircleDetailEnvelope;
  return response.data.circle;
}

// ===========================================================================
// Event WRITE functions (Task 1.1)
// ---------------------------------------------------------------------------
// PORT of mobile/src/api/calendarEvents.ts (createEvent/updateEvent/deleteEvent/
// completeEvent). Verified against backend/src/routes/calendarEvents.ts:
//   POST   /api/circles/:circleId/events                       → validateBody(eventSchema)
//   PATCH  /api/circles/:circleId/events/:eventId              → validateBody(updateEventSchema)
//   DELETE /api/circles/:circleId/events/:eventId?deleteScope=&scheduledDate=
//   POST   /api/circles/:circleId/events/:eventId/complete
// All guarded by requireAuth + requireCircleEditAccess (402/403 on rejection).
//
// scheduled_date / scheduled_time are NAIVE LOCAL values in the CARE RECIPIENT's
// timezone — callers MUST format them with the Stage 0 TZ-aware write helpers,
// never device-local Date math.
// ===========================================================================

export interface CreateEventRequest {
  event_type: EventType;
  title: string;
  // `null` clears on an EDIT (backend nullable on PATCH since 2026-11-08); a
  // create never sends null. Built with utils/editPatch.
  description?: string | null;

  // Medication-specific
  medication_name?: string;
  /** `null` clears on an edit (utils/editPatch). */
  medication_dosage?: string | null;

  // Medication enhancements (optional - backwards compatible)
  medication_photo_url?: string; // Storage path for medication photo
  rxcui?: string; // RxNorm Concept Unique Identifier
  track_refills?: boolean; // Whether to track refill status
  quantity_in_bottle?: number; // Initial quantity
  quantity_remaining?: number; // Current remaining
  pills_per_day?: number; // Pills taken per day
  /** Pills in ONE dose: what each confirmation deducts from the bottle (mobile sends it from the refill section). */
  pills_per_dose?: number;
  /**
   * The dose-time row that owns this medication's BOTTLE; null/absent means
   * this row owns it. Several dose times of one medication ("twice daily") are
   * separate series roots, so without this link the bottle — one physical
   * container — had no owning row and each dose drained its own counter at half
   * the real rate. The backend resolves `COALESCE(refill_group_id, id)` before
   * it decrements. Nullable AND optional, and they differ: absent leaves the
   * stored value alone, an explicit null detaches the row onto its own bottle.
   */
  refill_group_id?: string | null;
  alert_days_before?: number; // Days before to alert

  // OCR scanning fields (extracted from prescription label)
  // null clears on an edit (backend nullable since 2026-11-08).
  prescriber_name?: string | null;
  pharmacy_name?: string | null;
  pharmacy_phone?: string | null;
  rx_number?: string | null;
  scan_data?: { raw_text: string; scanned_at: string; source: 'medication_bottle' };

  // Scheduling — naive local values in the care recipient's timezone
  scheduled_date: string; // YYYY-MM-DD
  /**
   * HH:MM or HH:MM:SS. `null` = "Any time" on an EDIT of a timed TASK or
   * APPOINTMENT (the backend refuses it on a scheduled medication and a shift).
   */
  scheduled_time?: string | null;
  /** `null` clears the end on an edit. */
  duration_minutes?: number | null;
  /** `null` clears on an edit. */
  location?: string | null;
  /** Shifts only: the leads (subset of 60 | 120 | 240 | 1440, longest first), null = off. Never []. */
  reminder_leads_minutes?: number[] | null;
  /** Shifts only: the legacy mirror, always sent with the list = its smallest lead (shiftUtils shiftReminderBody). */
  reminder_lead_minutes?: number | null;

  /**
   * AS-NEEDED medication (create only — locked afterwards). The server pins the
   * schedule (no time/repeat/end date/reminders; "added on" = today in the
   * recipient's zone), so a create sends none of those.
   */
  as_needed?: boolean;
  /** Optional plain note, ≤100. Only valid with `as_needed`. `null` clears it on PATCH. */
  as_needed_reason?: string | null;

  /**
   * How the entry is being added. CREATE ONLY: the backend stores it once and
   * ignores it on an edit. The web app has no voice add and no label scan (both
   * are mobile-only), so every web create sends 'form' (`WEB_ENTRY_SOURCE`,
   * utils/entrySource.ts).
   */
  entry_source?: EntrySource;

  /**
   * APPOINTMENTS ONLY: link the visit to a doctor (must be an ACTIVE doctor of
   * this circle). `null` clears the link; absent leaves it untouched. Edits echo
   * the stored value: an unchanged `provider_id` is never re-validated server
   * side, so saving a form whose doctor was removed since keeps the link. An
   * edit aimed at an occurrence writes the series ROOT's link.
   */
  provider_id?: string | null;

  // Recurrence. `null` on an EDIT clears it ("Repeat: Once/Never" ends the
  // series; the server clears the days and end date with it and prunes the
  // children). Absent leaves it alone. See utils/recurrenceForSave.
  recurrence_rule?: string | null;
  /**
   * 0=Sun..6=Sat, only meaningful with `recurrence_rule: 'weekly'`. `null` is an
   * explicit "no specific days" — on PATCH it CLEARS a stored set (a days series
   * switched back to plain Weekly); absent leaves the stored value alone. `[]`
   * is rejected by the backend.
   */
  recurrence_days?: number[] | null;
  /** `null` on an EDIT clears the end date (the series runs on). */
  recurrence_end_date?: string | null;

  // Related event (e.g., follow-up linked to original)
  related_event_id?: string | null;

  // Task-specific
  assigned_to?: string | null;

  // Customization
  color_hex?: string;

  // Notifications
  notifications_enabled?: boolean;
  /**
   * The alert AT the scheduled time — the anchor, on by default (the column is
   * `BOOLEAN NOT NULL DEFAULT TRUE`). The four `reminder_*` flags below are the
   * opt-IN "earlier reminders"; this one is the opt-OUT primary alert.
   */
  reminder_at_due?: boolean;
  reminder_24h?: boolean;
  reminder_1h?: boolean;
  reminder_30m?: boolean;
  reminder_15m?: boolean;
}

export interface UpdateEventRequest extends Partial<CreateEventRequest> {
  /**
   * CARE SHIFTS ONLY, "All upcoming shifts": the date (`YYYY-MM-DD`, recipient frame) of the occurrence the
   * edit was opened from. The server splits the series there, so shifts BEFORE it keep what they had, and the
   * answer's `id` may be a NEW series root. Sent with the ROOT id only: never on a "This shift" edit, never on
   * a single shift, never with a date / repeat change (that is the reschedule route, which has its own
   * `from_date`; together they answer 409 RESCHEDULE_REQUIRED). A date the series does not fall on answers
   * 400 SHIFT_INVALID_DATE. A backend from before 2026-12-02 strips the key and edits the whole root.
   */
  from_date?: string;
}

/**
 * Scope of a delete (mobile/web parity): the recurring picker's choices. No scope = delete that series.
 * The backend no longer accepts `deleteScope=medication` (owner decision 2026-12-03: the app asks which
 * linked times, then sends one normal DELETE per time).
 */
export type DeleteEventScope = 'single' | 'future';

export interface DeleteEventOptions {
  deleteScope?: DeleteEventScope;
  scheduledDate?: string; // YYYY-MM-DD (required for scoped deletes)
}

/**
 * Shared by all four single-event writes below (create / update / complete /
 * medication-photo detail).
 *
 * Declared ONCE. It was declared twice, identically — legal, because TypeScript
 * MERGES interfaces of the same name and identical members, so the duplicate
 * cost nothing and reported nothing. The danger is the day the two copies stop
 * being identical: merging keeps both member sets, so an edit to one of them
 * would silently widen the type at every cast site rather than fail.
 */
interface SingleEventEnvelope {
  success: boolean;
  data: { event: CalendarEvent };
}

/**
 * The fields of a series ROOT the event form needs to edit that series: its
 * anchor (`scheduled_date`), clock, and recurrence pattern — plus its CONTENT
 * (`SeriesRootContentField`), optional only so a narrowed root built without
 * them (older call sites, test fixtures) still type-checks.
 */
export type SeriesRoot = Pick<
  CalendarEvent,
  | 'id'
  | 'scheduled_date'
  | 'scheduled_time'
  | 'duration_minutes'
  | 'recurrence_rule'
  | 'recurrence_days'
  | 'recurrence_end_date'
  | 'recurrence_anchor_date'
  | 'schedule_anchor_date'
> &
  Partial<Pick<CalendarEvent, SeriesRootContentField>>;

/**
 * The SERIES-LEVEL content the event form hydrates from the root, never from
 * the tapped occurrence. A completed or past occurrence can be frozen into its
 * own child row that KEEPS the title/description/assignee/reminders it had on
 * that day; hydrating from it and saving would push that day's stale values
 * back onto the whole series. See `AddEventModal`.
 */
export const SERIES_ROOT_CONTENT_FIELDS = [
  'title',
  'description',
  'location',
  'assigned_to',
  'medication_name',
  'medication_dosage',
  'as_needed_reason',
  'notifications_enabled',
  'reminder_at_due',
  'reminder_24h',
  'reminder_1h',
  'reminder_30m',
  'reminder_15m',
] as const;
export type SeriesRootContentField = (typeof SERIES_ROOT_CONTENT_FIELDS)[number];

/**
 * GET /circles/:circleId/events/:eventId, NARROWED to `SeriesRoot`.
 *
 * Used when the event form is opened from an OCCURRENCE (a virtual instance or
 * a materialized child) whose root is not already in the cache. Edits always
 * PATCH the root, so the form must hydrate from the root: a virtual instance
 * carries neither the root's `scheduled_date` (the series anchor) nor
 * `recurrence_days`.
 *
 * Narrowed on purpose: the detail response carries a SIGNED photo URL, and
 * signed URLs must never sit in the React Query cache (see
 * `getMedicationPhotoUrl` below). Only the scheduling fields and the series
 * content (`SERIES_ROOT_CONTENT_FIELDS`) are kept.
 */
export async function getSeriesRoot(circleId: string, eventId: string): Promise<SeriesRoot> {
  // SECURITY (web audit 2026-10-17): `eventId` can come straight from a URL a
  // stranger wrote — CalendarPage's `?eventId=` deep link (daily-update rows) —
  // and `URLSearchParams` has already DECODED it, so `?eventId=x%2Fnotes%3Fa%3D1`
  // arrives as `x/notes?a=1`. Interpolated raw, that rebuilt the Bearer-carrying
  // request path (`/events/x/notes?a=1`). Encoded, it stays ONE path segment and
  // the backend answers 404 (-> "This item is no longer available.").
  const response = (await apiClient.get(
    `/circles/${circleId}/events/${encodeURIComponent(eventId)}`,
  )) as unknown as SingleEventEnvelope;
  const event = response.data.event;
  return {
    id: event.id,
    scheduled_date: event.scheduled_date,
    scheduled_time: event.scheduled_time ?? null,
    duration_minutes: event.duration_minutes ?? null,
    recurrence_rule: event.recurrence_rule ?? null,
    recurrence_days: event.recurrence_days ?? null,
    recurrence_end_date: event.recurrence_end_date ?? null,
    recurrence_anchor_date: event.recurrence_anchor_date ?? null,
    ...(event.schedule_anchor_date ? { schedule_anchor_date: event.schedule_anchor_date } : {}),
    // Series CONTENT (never the signed photo URL). Explicit keys, nulls
    // included, so "the root has no description" is told apart from "unknown".
    title: event.title,
    description: event.description ?? null,
    location: event.location ?? null,
    assigned_to: event.assigned_to ?? null,
    medication_name: event.medication_name ?? null,
    medication_dosage: event.medication_dosage ?? null,
    as_needed_reason: event.as_needed_reason ?? null,
    notifications_enabled: event.notifications_enabled,
    reminder_at_due: event.reminder_at_due,
    reminder_24h: event.reminder_24h,
    reminder_1h: event.reminder_1h,
    reminder_30m: event.reminder_30m,
    reminder_15m: event.reminder_15m,
  };
}

/**
 * The fields of a medication ROOT that Today's first-med card reads
 * (`utils/firstMedLive`). Narrowed like `getSeriesRoot`: never the signed photo URL.
 */
export interface FirstMedLiveRoot {
  id: string;
  circle_id: string | null;
  event_type: string;
  parent_event_id: string | null;
  scheduled_date: string;
  scheduled_time: string | null;
  title: string;
  medication_name: string | null;
  medication_dosage: string | null;
  recurrence_rule: string | null;
  /** Weekday set of a weekly series, 0=Sun..6=Sat (the server's Mark it checks today is in it). */
  recurrence_days?: number[] | null;
  discontinued_at: string | null;
  as_needed: boolean;
}

/**
 * GET /circles/:circleId/events/:eventId, NARROWED to `FirstMedLiveRoot`: the medication
 * Today's first-med card is about, as the server has it NOW. A deleted medication answers 404
 * (`deleted_at` rows too); the caller turns that into "gone".
 */
export async function getFirstMedRoot(circleId: string, eventId: string): Promise<FirstMedLiveRoot> {
  const response = (await apiClient.get(
    `/circles/${circleId}/events/${encodeURIComponent(eventId)}`,
  )) as unknown as SingleEventEnvelope;
  const event = response.data.event;
  return {
    id: event.id,
    circle_id: event.circle_id ?? null,
    event_type: event.event_type,
    parent_event_id: event.parent_event_id ?? null,
    scheduled_date: String(event.scheduled_date ?? '').slice(0, 10),
    scheduled_time: event.scheduled_time ?? null,
    title: event.title ?? '',
    medication_name: event.medication_name ?? null,
    medication_dosage: event.medication_dosage ?? null,
    recurrence_rule: event.recurrence_rule ?? null,
    recurrence_days: event.recurrence_days ?? null,
    discontinued_at: event.discontinued_at ?? null,
    as_needed: event.as_needed === true,
  };
}

/**
 * Fetch the SIGNED medication photo URL for one event, on demand.
 *
 * Two things force this shape:
 *
 *  1. The events LIST endpoint deliberately omits `medication_photo_url` —
 *     detail-only fields are fetched per event — so a photo can only come from
 *     `GET /circles/:id/events/:eventId`, which signs it (backend
 *     calendarEvents.ts, "Sign medication photo URL for detail view").
 *  2. Signed Storage URLs must NEVER sit in the React Query cache or any
 *     persistent store, the same rule `api/documents.ts` follows for
 *     `file_url`. So this returns the URL directly rather than exposing the
 *     whole cached event, and callers hold it in transient component state.
 *
 * Returns null when the medication has no photo, or when the fetch fails — a
 * missing photo must never block the detail view from rendering.
 */
export async function getMedicationPhotoUrl(
  circleId: string,
  eventId: string,
): Promise<string | null> {
  try {
    const response = (await apiClient.get(
      `/circles/${circleId}/events/${eventId}`,
    )) as unknown as SingleEventEnvelope;
    return response.data.event.medication_photo_url ?? null;
  } catch {
    // Never log — the URL and its labels are PHI-adjacent.
    return null;
  }
}

/**
 * One key per request OBJECT: a "Retry" that re-sends the same failed dose-time object reuses the
 * key of its first try, so a first attempt that landed (answer lost) is replayed, never doubled
 * (retry review N1). Dropped on success and on a definite refusal.
 */
const createKeys = new WeakMap<object, string>();
const updateKeys = new WeakMap<object, { key: string; eventId: string }>();

export async function createEvent(
  circleId: string,
  data: CreateEventRequest,
  /**
   * A caller-held key (1.4.6 first run: minted with the draft and stored, so a reload or a second tab sends the
   * SAME key with the same body). Default: one key per body object, as before.
   */
  opts: { idempotencyKey?: string } = {}
): Promise<CalendarEvent> {
  // One Idempotency-Key per save: a lost response is retried with it and the
  // backend replays the first answer instead of writing a second event.
  const key = opts.idempotencyKey ?? createKeys.get(data) ?? newIdempotencyKey();
  createKeys.set(data, key);
  try {
    const response = (await sendIdempotentWrite(
      'event_create',
      (config) =>
        config
          ? apiClient.post(`/circles/${circleId}/events`, data, config)
          : apiClient.post(`/circles/${circleId}/events`, data),
      key
    )) as unknown as SingleEventEnvelope;
    createKeys.delete(data);
    return response.data.event;
  } catch (err) {
    if (!isRetryableWriteFailure(err)) createKeys.delete(data);
    throw err;
  }
}

/**
 * PATCH /circles/:circleId/events/:eventId — edit an event. Edits ALWAYS target
 * the PARENT series; callers pass `eventId = event.parent_event_id || event.id`
 * and a plain partial body (no scope param — mobile has no "this event only"
 * edit).
 */
export async function updateEvent(
  circleId: string,
  eventId: string,
  data: UpdateEventRequest
): Promise<CalendarEvent> {
  // Same rule as createEvent: a key per request OBJECT (and target), kept while the answer is
  // ambiguous so a repeated Save of an unchanged form replays instead of writing twice.
  const held = updateKeys.get(data);
  const key = held && held.eventId === `${circleId}/${eventId}` ? held.key : newIdempotencyKey();
  updateKeys.set(data, { key, eventId: `${circleId}/${eventId}` });
  try {
    const response = (await sendIdempotentWrite(
      'event_update',
      (config) =>
        config
          ? apiClient.patch(`/circles/${circleId}/events/${eventId}`, data, config)
          : apiClient.patch(`/circles/${circleId}/events/${eventId}`, data),
      key
    )) as unknown as SingleEventEnvelope;
    updateKeys.delete(data);
    return response.data.event;
  } catch (err) {
    if (!isRetryableWriteFailure(err)) updateKeys.delete(data);
    throw err;
  }
}

/** What a delete tells the client beyond "it worked" (PK3). */
export interface DeleteEventResult {
  /** True when a whole-medication delete kept its recorded doses for the reports. */
  historyKept: boolean;
  /** 1.4.6: a medication delete left its past days on the calendar (`data.kept_past_days`). */
  keptPastDays?: boolean;
  /**
   * How many dose-time series a medication delete removed (the server's
   * additive `series_count`). Absent on a backend that predates it and on every
   * non-medication delete.
   */
  seriesCount?: number;
}

/**
 * DELETE /circles/:circleId/events/:eventId — delete an event. Deletes ARE
 * scoped: recurring events pass `deleteScope` (`single` | `future`) +
 * `scheduledDate` as query params; non-recurring events pass neither.
 */
export async function deleteEvent(
  circleId: string,
  eventId: string,
  options?: DeleteEventOptions
): Promise<DeleteEventResult> {
  const params = new URLSearchParams();
  if (options?.deleteScope) params.set('deleteScope', options.deleteScope);
  if (options?.scheduledDate) params.set('scheduledDate', options.scheduledDate);
  const qs = params.toString();
  const response = (await apiClient.delete(
    `/circles/${circleId}/events/${eventId}${qs ? `?${qs}` : ''}`
  )) as unknown as { data?: { history_kept?: boolean; kept_past_days?: boolean; series_count?: number } } | undefined;
  // PK3: the server answers `data.history_kept: true` when a whole-medication delete kept
  // the recorded doses (soft delete). Absent on an older server and on every other delete.
  const seriesCount = response?.data?.series_count;
  return {
    historyKept: response?.data?.history_kept === true,
    // Only when the server answered with a body: true = kept, false = answered without keeping.
    ...(response?.data ? { keptPastDays: response.data.kept_past_days === true } : {}),
    ...(typeof seriesCount === 'number' ? { seriesCount } : {}),
  };
}

/**
 * GET /circles/:circleId/events/:eventId/delete-impact — how many visit notes the same DELETE would remove
 * (tasks and appointments only; 1.4.6). `scheduledDate` is required for both scopes.
 */
export async function getDeleteImpact(
  circleId: string,
  eventId: string,
  options: { deleteScope: 'single' | 'future'; scheduledDate: string },
  signal?: AbortSignal
): Promise<number> {
  const response = (await apiClient.get(`/circles/${circleId}/events/${eventId}/delete-impact`, {
    params: { deleteScope: options.deleteScope, scheduledDate: options.scheduledDate },
    signal,
  })) as unknown as { data?: { note_count?: number } };
  const n = response?.data?.note_count;
  if (typeof n !== 'number') throw new Error('delete-impact: no count');
  return n;
}

/**
 * POST /circles/:circleId/events/:eventId/complete — complete a task/appt.
 *
 * `scheduledDate` says WHICH DAY of a recurring series is being completed.
 * `completed_at` lives on a ROW, and a series is addressed by its ROOT
 * (`parent_event_id || id`), so without it the server can only stamp the root —
 * the series' FIRST day, not the day the caregiver clicked. The calendar's
 * recurring occurrences are also VIRTUAL rows the backend synthesises with a
 * composite id (`${parentId}_${date}`, `is_virtual: true`), which no `id`
 * column can match at all: root + date is the only addressable form they have.
 *
 * OMITTED FOR EVERYTHING ELSE. A one-off, or any row addressed by its own id,
 * already IS its occurrence — and with no date this sends the exact body-less
 * POST every shipped client sends, which the OLD server must keep answering
 * through the deploy window. Same wire contract as mobile, so one backend
 * serves both.
 */
export async function completeEvent(
  circleId: string,
  eventId: string,
  scheduledDate?: string
): Promise<CalendarEvent> {
  const path = `/circles/${circleId}/events/${eventId}/complete`;
  // One argument, no body — literally the shipped call — unless there is a date.
  const response = (await (scheduledDate
    ? apiClient.post(path, { scheduled_date: scheduledDate })
    : apiClient.post(path))) as unknown as SingleEventEnvelope;
  // 1.4.3: a re-send of a completion that already landed answers 200 with
  // `replayed: true` (no second feed row, no second push). That is SUCCESS, so
  // nothing here branches on it; `event` may be absent on a replay, and every
  // caller reads it optionally.
  return response.data?.event;
}

// ---------------------------------------------------------------------------
// Medication discontinue / reactivate (Stage 4 — Web).
// Verified against backend/src/routes/calendarEvents.ts:
//   PATCH /api/circles/:circleId/events/:eventId/medication-status
//     body { discontinued: boolean, scope?: 'series' | 'medication' }  (never 'link': removed 2026-12-03)
//     (requireAuth + requireCircleEditAccess)
//     → { success, data: { event: { id, parent_event_id, discontinued_at },
//                          discontinued, affected_count, series_count } }
// The backend resolves the series root (parent_event_id ?? id) and propagates
// to every physical child, so passing ANY instance id (including a child) is
// safe. `discontinued: true` inactivates (keeps the record, stops reminders +
// materialization); `false` reactivates. After query invalidation a discontinue
// removes only the occurrences DUE AFTER the discontinue instant from the
// calendar; the earlier ones stay, now carrying `discontinued_at` so the UI can
// mark them inactive.
// ---------------------------------------------------------------------------

/**
 * How wide a medication-status change reaches.
 *
 *  - `series`     — the resolved series root + its physical children only. What this app sends, once per
 *                   time the customer chose (owner decision 2026-12-03: the app asks, the customer decides).
 *  - `medication` — the OLDER name + dose rule, kept server-side for shipped apps. This app never sends it.
 *
 * There is no `link` scope: the backend does not act on linked times by itself.
 */
export type MedicationStatusScope = 'series' | 'medication';

export interface MedicationStatusResult {
  /** The updated series-root row (subset projection from the backend). */
  event: Pick<CalendarEvent, 'id' | 'parent_event_id' | 'discontinued_at'>;
  /** Echoes the requested state: true = discontinued, false = reactivated. */
  discontinued: boolean;
  /** How many rows (root + physical children) were updated. */
  affected_count: number;
  /**
   * How many SERIES ROOTS were actually mutated (1 for `scope: 'series'`).
   */
  /**
  * OPTIONAL: a backend predating this field omits it. Typed as required,
  * TypeScript vouches for a value that is `undefined` at runtime and every
  * analytics call ships `undefined`. Read as `?? 0`.
  */
  series_count?: number;
}

interface MedicationStatusEnvelope {
  success: boolean;
  data: MedicationStatusResult;
}

/**
 * PATCH /circles/:circleId/events/:eventId/medication-status — discontinue
 * (`discontinued: true`) or reactivate (`discontinued: false`) a medication.
 * Targets the series root + all physical children server-side. Pass any
 * instance id (parent or child).
 *
 * Omitted scope = the backend's `'series'` default.
 */
export async function setMedicationStatus(
  circleId: string,
  eventId: string,
  discontinued: boolean,
  scope?: MedicationStatusScope
): Promise<MedicationStatusResult> {
  const response = (await apiClient.patch(
    `/circles/${circleId}/events/${eventId}/medication-status`,
    scope ? { discontinued, scope } : { discontinued }
  )) as unknown as MedicationStatusEnvelope;
  return response.data;
}

/**
 * 1.4.6 H20: the repeat and end date of a medication, from now on: ONE request for "All" (`scope: 'link'`) or
 * "Only" (`scope: 'only'`). `dry_run: true` answers what it would do (first day per time) and writes nothing.
 * One Idempotency-Key per request OBJECT (a Retry of the same body replays), dropped on success or refusal.
 * Refusals are `err.error.code`: LINK_CHANGED / NOT_RECURRING / INVALID_RECURRENCE (409/400),
 * SCHEDULE_CHANGES_OFF and a busy 503 (retryable).
 */
const scheduleKeys = new WeakMap<object, { key: string; target: string }>();

export async function changeMedicationSchedule(
  circleId: string,
  eventId: string,
  body: ScheduleRequestBody
): Promise<ScheduleAnswer> {
  const path = `/circles/${circleId}/medications/${eventId}/schedule`;
  if (body.dry_run) {
    const response = (await apiClient.post(path, body)) as unknown as { data: ScheduleAnswer };
    return response.data;
  }
  const target = `${circleId}/${eventId}`;
  const held = scheduleKeys.get(body);
  const key = held && held.target === target ? held.key : newIdempotencyKey();
  scheduleKeys.set(body, { key, target });
  try {
    const response = (await sendIdempotentWrite(
      'event_update',
      (config) => (config ? apiClient.post(path, body, config) : apiClient.post(path, body)),
      key
    )) as unknown as { data: ScheduleAnswer };
    scheduleKeys.delete(body);
    return response.data;
  } catch (err) {
    if (!isRetryableWriteFailure(err)) scheduleKeys.delete(body);
    throw err;
  }
}

// ===========================================================================
// Web Zod schema (Task 1.2)
// ---------------------------------------------------------------------------
// DUPLICATES backend/src/routes/calendarEvents.ts `eventSchema` field
// constraints (backend Zod is inline-per-route, not importable — duplication is
// intended). `.max()` / enum caps mirror the backend EXACTLY so client and
// server agree. Validated on submit by the AddEvent form; the backend re-checks
// regardless.
//
// One deliberate tightening: backend stores `recurrence_rule` as a loose
// `z.string().max(20)`. The web form only ever produces the values the mobile
// AddEventScreen produces — daily | every_other_day | weekly | monthly | yearly
// | cycle:N:M — so the web schema constrains to that set (still ≤20 chars,
// always a subset the backend accepts).
// ===========================================================================

/** Recurrence rule values the AddEvent form can emit (mirrors mobile). */
export const RECURRENCE_PRESETS = [
  'daily',
  'every_other_day',
  'weekly',
  'monthly',
  'yearly',
] as const;

/** `cycle:N:M` — N days on, M days off (e.g. chemo cycles). */
const CYCLE_RULE_RE = /^cycle:\d{1,3}:\d{1,3}$/;

const recurrenceRuleSchema = z
  .string()
  .max(20)
  .refine(
    (rule) => (RECURRENCE_PRESETS as readonly string[]).includes(rule) || CYCLE_RULE_RE.test(rule),
    { message: 'invalidRecurrenceRule' }
  );

// VALIDATION MESSAGES on the fields the AddEvent form actually renders are i18n
// KEY NAMES, never prose — same contract as `src/lib/vitals.ts`. AddEventModal
// maps them through `messageFor()` into `calendar:addEvent.validation.*`.
// Fields the form cannot populate by hand keep Zod's defaults; the consumer's
// `defaultValue` fallback catches those as a generic localized line.
export const eventFormSchema = z.object({
  event_type: z.enum(['medication', 'appointment', 'task', 'shift']),
  title: z.string().min(1, { message: 'titleRequired' }).max(EVENT_FIELD_LIMITS.title, { message: 'titleTooLong' }),
  // Clearable fields are `.nullable()`: an EDIT sends null to clear an emptied
  // field (backend PATCH accepts it). A create never sends null (utils/editPatch).
  description: z.string().max(EVENT_FIELD_LIMITS.description, { message: 'descriptionTooLong' }).nullable().optional(),

  // Medication-specific
  medication_name: z.string().max(MEDICATION_FIELD_LIMITS.name, { message: 'medicationNameTooLong' }).optional(),
  medication_dosage: z.string().max(MEDICATION_FIELD_LIMITS.dosage, { message: 'dosageTooLong' }).nullable().optional(),

  // Medication enhancements
  medication_photo_url: z.string().max(2048).optional(),
  rxcui: z.string().max(100).optional(),
  track_refills: z.boolean().optional(),
  quantity_in_bottle: z.number().int().min(1).optional(),
  quantity_remaining: z.number().int().min(0).optional(),
  pills_per_day: z.number().int().min(1).optional(),
  pills_per_dose: z.number().int().min(1).optional(),
  // Mirrors the backend's `refill_group_id: z.string().uuid().nullable().optional()`.
  // Sibling dose rows created by the first-run wizard carry the primary row's
  // id here so every dose time decrements ONE bottle.
  refill_group_id: z.string().uuid().nullable().optional(),
  alert_days_before: z
    .number()
    .int()
    .min(1, { message: 'alertDaysRange' })
    .max(90, { message: 'alertDaysRange' })
    .optional(),

  // Scheduling — naive local values in the care recipient's timezone
  scheduled_date: z.string().max(10),
  scheduled_time: z.string().max(8).nullable().optional(),
  duration_minutes: z.number().nullable().optional(),
  location: z.string().max(EVENT_FIELD_LIMITS.location, { message: 'locationTooLong' }).nullable().optional(),

  // Recurrence
  recurrence_rule: recurrenceRuleSchema.nullable().optional(),
  // Mirrors backend `eventSchema.recurrence_days`: 0..6, 1..7 entries, `null`
  // = explicit "no specific days" (clears on PATCH).
  recurrence_days: z.array(z.number().int().min(0).max(6)).min(1).max(7).nullable().optional(),
  recurrence_end_date: z.string().max(10).nullable().optional(),

  // As-needed (PRN) medication — mirrors the backend's eventSchema.
  as_needed: z.boolean().optional(),
  as_needed_reason: z.string().max(MEDICATION_FIELD_LIMITS.asNeededReason, { message: 'reasonTooLong' }).nullable().optional(),

  // How the entry was added — mirrors the backend's create schema.
  entry_source: z.enum(ENTRY_SOURCES).optional(),

  // Appointments only: the doctor this visit is with (null clears the link).
  provider_id: z.string().uuid().nullable().optional(),

  // Task-specific
  assigned_to: z.string().uuid().nullable().optional(),

  // Related event
  related_event_id: z.string().uuid().nullable().optional(),

  // Customization
  color_hex: z.string().max(9).optional(),

  // Notifications
  notifications_enabled: z.boolean().optional(),
  reminder_at_due: z.boolean().optional(),
  reminder_24h: z.boolean().optional(),
  reminder_1h: z.boolean().optional(),
  reminder_30m: z.boolean().optional(),
  reminder_15m: z.boolean().optional(),

  // OCR scanning fields
  // Nullable like the backend's: an edit sends null to clear an emptied field.
  prescriber_name: z.string().max(MEDICATION_FIELD_LIMITS.prescriberName).nullable().optional(),
  pharmacy_name: z.string().max(MEDICATION_FIELD_LIMITS.pharmacyName).nullable().optional(),
  pharmacy_phone: z.string().max(MEDICATION_FIELD_LIMITS.pharmacyPhone).nullable().optional(),
  rx_number: z.string().max(MEDICATION_FIELD_LIMITS.rxNumber).nullable().optional(),
  scan_data: z
    .object({
      raw_text: z.string().max(5000),
      scanned_at: z.string().max(30),
      source: z.enum(['medication_bottle']),
    })
    .optional(),
});

export type EventFormValues = z.infer<typeof eventFormSchema>;

/** Partial schema for EDIT mode (mirrors backend `eventSchema.partial()`). */
export const eventFormUpdateSchema = eventFormSchema.partial();
