import type { CalendarEvent } from '@/api/calendarEvents';
import type { HourCycle } from '@/utils/hourCycle';
import {
  getTimezoneOffsetMinutes,
  getTimezoneSuffix,
  formatTimeOfDay,
  getDeviceTimezone,
  timezonesAreDifferent,
  viewerDayMarker,
  zoneReferenceInstant,
} from '@/utils/timezone';
import { instantFromNaiveTimeInZone } from '@/utils/recipientEventDate';
import { wallTimeToInstant } from '@/utils/wallTimeToInstant';
import { addDays } from '@/components/calendar/dateMath';
import { formatRecurrenceLabel } from '@/components/calendar/recurrenceLabel';

// Pure helpers for the care-shifts feature (docs/plans/care-shifts.md). A shift
// is a `calendar_events` row with `event_type = 'shift'`; `scheduled_date` +
// `scheduled_time` are NAIVE LOCAL values in the CARE RECIPIENT's timezone and
// the end is `naive start + duration_minutes` (it may cross midnight). Nothing
// here builds a `Date` from those strings.

export type { ShiftScope } from '@/api/shifts';

/**
 * May the viewer put THEMSELVES on a shift (Take, "Me" in the form)? The person
 * receiving care never covers their own shift. The per-viewer flag is not on
 * the circle-detail payload, so it is read off the member list. Gate this on top
 * of write access; create/edit/assign keep plain write gating.
 */
export function canCoverShifts(
  members: readonly { id: string; is_care_recipient?: boolean | null }[],
  viewerId: string | null | undefined
): boolean {
  return !members.some((m) => m.id === viewerId && m.is_care_recipient === true);
}

/** The reminder choices (`reminder_lead_minutes`): 60 | 120 | 240 | 1440, null = off. */
export const SHIFT_REMINDER_LEADS = [null, 60, 120, 240, 1440] as const;
export type ShiftReminderLead = (typeof SHIFT_REMINDER_LEADS)[number];
/** The form's default reminder: 1 hour before. */
export const DEFAULT_SHIFT_REMINDER_LEAD: ShiftReminderLead = 60;

/** One lead time in minutes (1.4.2: a shift keeps several, `reminder_leads_minutes`). */
export type ShiftLead = 60 | 120 | 240 | 1440;
/** The Reminders card's rows and the order a saved set is kept in: longest lead first. */
export const SHIFT_LEAD_ROWS: readonly ShiftLead[] = [1440, 240, 120, 60];
/** A shift's reminders: the leads, longest first, or `null` = off. Never an empty array. */
export type ShiftReminders = ShiftLead[] | null;
/** A new shift reminds 1 hour before. */
export const DEFAULT_SHIFT_REMINDERS: ShiftLead[] = [60];

/** Only the allowed leads, de-duplicated, longest first; nothing left = `null` (Off). */
export function normalizeShiftLeads(leads: readonly unknown[] | null | undefined): ShiftReminders {
  if (!Array.isArray(leads)) return null;
  const out = SHIFT_LEAD_ROWS.filter((m) => leads.includes(m));
  return out.length > 0 ? out : null;
}

/**
 * A shift row's reminders. Prefers `reminder_leads_minutes`; an older backend or a cached row with only the
 * legacy single `reminder_lead_minutes` reads as that one lead; neither = Off.
 */
export function shiftReminderLeads(
  shift: { reminder_leads_minutes?: number[] | null; reminder_lead_minutes?: number | null } | null | undefined
): ShiftReminders {
  if (!shift) return null;
  if (shift.reminder_leads_minutes !== undefined) return normalizeShiftLeads(shift.reminder_leads_minutes);
  const one = shift.reminder_lead_minutes;
  return one == null ? null : normalizeShiftLeads([one]);
}

/** Same set (order-insensitive; `null` and `[]` are both Off). */
export function sameShiftLeads(a: readonly number[] | null | undefined, b: readonly number[] | null | undefined): boolean {
  const x = normalizeShiftLeads(a ?? null);
  const y = normalizeShiftLeads(b ?? null);
  if (x === null || y === null) return x === y;
  return x.length === y.length && x.every((m, i) => m === y[i]);
}

/** The Reminders card: the "Enable notifications" toggle and the checked rows (kept while it is off). */
export interface ShiftReminderState {
  enabled: boolean;
  leads: ShiftLead[];
}

export function shiftReminderStateFrom(reminders: ShiftReminders): ShiftReminderState {
  const leads = normalizeShiftLeads(reminders);
  return leads ? { enabled: true, leads } : { enabled: false, leads: [] };
}

/** What is saved: the checked leads (longest first) while the toggle is on, else `null`. Never `[]`. */
export function shiftRemindersForSave(state: ShiftReminderState): ShiftReminders {
  return state.enabled ? normalizeShiftLeads(state.leads) : null;
}

/** The toggle: off keeps the checks; on restores them, or 1 hour when none is checked. */
export function setShiftRemindersEnabled(state: ShiftReminderState, on: boolean): ShiftReminderState {
  if (!on) return { ...state, enabled: false };
  return { enabled: true, leads: state.leads.length > 0 ? state.leads : [...DEFAULT_SHIFT_REMINDERS] };
}

/**
 * A row click: checks / unchecks that lead on its own (the task card's checkboxes). Unchecking the LAST one
 * turns the toggle off, as on the task card ("nothing selected" and "off" mean the same).
 */
export function toggleShiftLead(state: ShiftReminderState, lead: ShiftLead): ShiftReminderState {
  const has = state.leads.includes(lead);
  const leads = normalizeShiftLeads(has ? state.leads.filter((m) => m !== lead) : [...state.leads, lead]) ?? [];
  return { enabled: leads.length > 0 ? state.enabled || !has : false, leads };
}

/**
 * The reminder fields of EVERY shift write (create, edit, series edit / reschedule, add-next, take): the list
 * AND the legacy single `reminder_lead_minutes` = its smallest lead (null when off). The backend lets the list
 * win; a rolled-back backend still stores the smallest lead instead of silently dropping the edit. Never send
 * the list without its mirror.
 */
export function shiftReminderBody(reminders: ShiftReminders): {
  reminder_lead_minutes: ShiftLead | null;
  reminder_leads_minutes: ShiftReminders;
} {
  const leads = normalizeShiftLeads(reminders);
  return {
    reminder_lead_minutes: leads ? leads[leads.length - 1] : null,
    reminder_leads_minutes: leads,
  };
}

export const MIN_SHIFT_MINUTES = 15;
export const MAX_SHIFT_MINUTES = 1440;
export const SHIFT_NAME_MAX = 60;

export function isShiftEvent(event: Pick<CalendarEvent, 'event_type'>): boolean {
  return event.event_type === 'shift';
}

/**
 * LOCKED FOR THIS VIEWER (1.4.4 build 6): someone ELSE is on the shift and the viewer is neither the owner
 * nor a manager (`canManage` = useCircle's canManageMembers). Its date, start, duration and repeat cannot be
 * changed, nobody else can be put on it and it cannot be deleted (the server answers 403
 * SHIFT_EDIT_FORBIDDEN / SHIFT_ASSIGN_FORBIDDEN / SHIFT_DROP_FORBIDDEN). Renaming it and its reminders stay
 * open to any editor. An OPEN shift is never locked. Mobile twin: utils/shifts isShiftLockedForViewer.
 */
export function isShiftLockedForViewer(
  shift: Pick<CalendarEvent, 'assigned_to'> | null | undefined,
  viewerId: string | null | undefined,
  canManage: boolean
): boolean {
  if (!shift?.assigned_to) return false;
  return shift.assigned_to !== viewerId && !canManage;
}

/** OPEN = nobody on it. */
export function isShiftOpen(shift: Pick<CalendarEvent, 'assigned_to'>): boolean {
  return !shift.assigned_to;
}

export function isShiftRepeating(
  shift: Pick<CalendarEvent, 'recurrence_rule' | 'parent_event_id'>
): boolean {
  return !!shift.recurrence_rule || !!shift.parent_event_id;
}

/**
 * Does the assignee hold ONLY this day of a repeating shift ("Just this one")? True for a
 * physical occurrence whose series default person (the root's) is somebody else or nobody.
 * `false` whenever we cannot tell (root not loaded yet, a virtual row, the root itself), so
 * the UI falls back to the series wording rather than claiming "this day only".
 */
export function holdsOnlyThisDay(
  shift: Pick<CalendarEvent, 'id' | 'assigned_to' | 'parent_event_id' | 'is_virtual'>,
  root: Pick<CalendarEvent, 'id' | 'assigned_to'> | null | undefined
): boolean {
  if (!shift.assigned_to || !shift.parent_event_id || shift.is_virtual === true) return false;
  if (!root || root.id === shift.id || root.id !== shift.parent_event_id) return false;
  return root.assigned_to !== shift.assigned_to;
}

/** The series root of a shift row (itself for a one-off or a root). */
export function shiftRootId(shift: Pick<CalendarEvent, 'id' | 'parent_event_id'>): string {
  return shift.parent_event_id || shift.id;
}

/**
 * The id "This shift" edits. The calendar list gives the first day of a repeating ROOT the bare root id
 * (rule, no parent), which the server cannot tell from "All upcoming" (no from_date). Send the occurrence
 * id form `${rootId}_${date}` instead; a virtual / physical occurrence and a one-off keep their own id.
 */
export function shiftOwnId(
  event: Pick<CalendarEvent, 'id' | 'parent_event_id' | 'recurrence_rule' | 'scheduled_date'>
): string {
  return event.recurrence_rule && !event.parent_event_id
    ? `${event.id}_${event.scheduled_date}`
    : event.id;
}

/**
 * Is the series DEFAULT person open, as far as the rows we hold can tell?
 * `true` / `false` when known, `undefined` when nothing we hold says. Read from, in
 * order: the root row when it is loaded (or fetched), the event itself when it is
 * virtual (a virtual occurrence inherits its root's person), any loaded VIRTUAL
 * sibling (same root, same inheritance), then `fetchedRoot`. Mirrors mobile's
 * `seriesDefaultOpen`.
 */
export function seriesDefaultOpen(
  event: Pick<CalendarEvent, 'id' | 'parent_event_id' | 'is_virtual' | 'assigned_to'>,
  loaded: readonly CalendarEvent[],
  fetchedRoot?: Pick<CalendarEvent, 'id' | 'assigned_to'> | null
): boolean | undefined {
  const rootId = shiftRootId(event);
  const root = loaded.find((e) => e.id === rootId) ?? (fetchedRoot?.id === rootId ? fetchedRoot : undefined);
  if (root) return !root.assigned_to;
  if (event.is_virtual === true) return !event.assigned_to;
  const sibling = loaded.find((e) => e.is_virtual === true && e.parent_event_id === rootId);
  if (sibling) return !sibling.assigned_to;
  return undefined;
}

/**
 * May the viewer take "this and every future one"? The server answers 409
 * SHIFT_ALREADY_TAKEN for a `future` take on a series whose DEFAULT person is
 * someone else (only managers / the owner take that over), so the option is
 * offered only when the series default is open, or for owner / manager. When the
 * default can't be read from what is loaded it is not offered until
 * `fetchedRoot` arrives.
 */
export function canTakeFuture(
  event: CalendarEvent,
  loaded: readonly CalendarEvent[],
  canAssignOthers: boolean,
  fetchedRoot?: Pick<CalendarEvent, 'id' | 'assigned_to'> | null
): boolean {
  if (!isShiftRepeating(event)) return false;
  if (canAssignOthers) return true;
  return seriesDefaultOpen(event, loaded, fetchedRoot) === true;
}

function parseHm(time: string | null | undefined): number | null {
  if (!time) return null;
  const [h, m] = time.split(':');
  const hours = parseInt(h, 10);
  const minutes = parseInt(m, 10);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  return hours * 60 + minutes;
}

function hm(totalMinutes: number): string {
  const wrapped = ((totalMinutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(wrapped / 60)).padStart(2, '0')}:${String(wrapped % 60).padStart(2, '0')}`;
}

export interface ShiftEnd {
  /** `YYYY-MM-DD`, naive recipient-local. */
  date: string;
  /** `HH:MM`. */
  time: string;
  /** The end lands on a later calendar day than the start. */
  nextDay: boolean;
}

/**
 * The naive-local end of a shift: start + duration, rolling past midnight. DST
 * is deliberately NOT applied (the entered wall times are what is shown).
 */
export function shiftEnd(startDate: string, startTime: string, durationMinutes: number): ShiftEnd {
  const start = parseHm(startTime) ?? 0;
  const total = start + durationMinutes;
  const dayOffset = Math.floor(total / 1440);
  return { date: addDays(startDate, dayOffset), time: hm(total), nextDay: dayOffset >= 1 };
}

/** Chronological order: date, then time, then name (stable for equal starts). */
export function sortShifts(shifts: readonly CalendarEvent[]): CalendarEvent[] {
  return [...shifts].sort((a, b) => {
    if (a.scheduled_date !== b.scheduled_date) return a.scheduled_date < b.scheduled_date ? -1 : 1;
    const at = a.scheduled_time ?? '';
    const bt = b.scheduled_time ?? '';
    if (at !== bt) return at < bt ? -1 : 1;
    return (a.title || '').localeCompare(b.title || '');
  });
}

export function shiftsOnDay(shifts: readonly CalendarEvent[], date: string): CalendarEvent[] {
  return sortShifts(shifts.filter((s) => s.scheduled_date === date));
}

export function countOpen(shifts: readonly CalendarEvent[]): number {
  return shifts.reduce((n, s) => (isShiftOpen(s) ? n + 1 : n), 0);
}

/** Group by `scheduled_date`, each day sorted by start. */
export function groupShiftsByDay(shifts: readonly CalendarEvent[]): Map<string, CalendarEvent[]> {
  const byDay = new Map<string, CalendarEvent[]>();
  for (const shift of sortShifts(shifts)) {
    const list = byDay.get(shift.scheduled_date);
    if (list) list.push(shift);
    else byDay.set(shift.scheduled_date, [shift]);
  }
  return byDay;
}

/**
 * The open-shift badge window: from now through the next 7 days, in the
 * recipient's timezone — `today` .. `today + 6`... plus today's already-started
 * shifts are still "today", so the window is the 7 calendar days starting today.
 */
export function openShiftWindow(today: string): { start: string; end: string } {
  return { start: today, end: addDays(today, 6) };
}

/** Has the shift already ENDED (naive end resolved in the recipient's zone) at `now`? */
export function hasShiftEnded(
  shift: Pick<CalendarEvent, 'scheduled_date' | 'scheduled_time' | 'duration_minutes'>,
  timezone: string,
  now: Date = new Date()
): boolean {
  const end = shiftEnd(
    shift.scheduled_date,
    shift.scheduled_time ?? '00:00',
    shift.duration_minutes ?? 0
  );
  const mins = parseHm(end.time) ?? 0;
  const endInstant = instantFromNaiveTimeInZone(end.date, Math.floor(mins / 60), mins % 60, timezone);
  return endInstant.getTime() <= now.getTime();
}

/** Open shifts that have not ended yet: what the Shifts badge counts. */
export function countOpenUpcoming(
  shifts: readonly CalendarEvent[],
  timezone: string,
  now: Date = new Date()
): number {
  return shifts.reduce(
    (n, s) => (isShiftOpen(s) && !hasShiftEnded(s, timezone, now) ? n + 1 : n),
    0
  );
}

export interface ShiftCoverage {
  total: number;
  /** Unfilled and not yet ended: someone can still take it. */
  open: number;
  /** Unfilled and already ENDED (the card's "Not covered"): nothing left to take. */
  notCovered: number;
}

/**
 * Counts for one set of shifts (a day). An unfilled shift that has ended is "not covered",
 * never "open": the card says "Not covered" and the server refuses a take (409 SHIFT_ENDED).
 * Mirrors mobile's `summariseShifts`.
 */
export function summariseShifts(
  shifts: readonly CalendarEvent[],
  timezone: string,
  now: Date = new Date()
): ShiftCoverage {
  const out: ShiftCoverage = { total: 0, open: 0, notCovered: 0 };
  for (const s of shifts) {
    out.total += 1;
    if (!isShiftOpen(s)) continue;
    if (hasShiftEnded(s, timezone, now)) out.notCovered += 1;
    else out.open += 1;
  }
  return out;
}

/** The month dot for a day: an open shift wins, then an ended unfilled one, else covered. */
export function coverageState(c: ShiftCoverage): 'open' | 'notCovered' | 'covered' {
  if (c.open > 0) return 'open';
  if (c.notCovered > 0) return 'notCovered';
  return 'covered';
}

/**
 * The coverage half of a day summary (keys namespaced, so any `t` works): "1 open", "none open",
 * "1 not covered", "1 open · 1 not covered". Mirrors mobile's `coverageLabel`.
 */
export function coverageLabel(
  t: (key: string, opts?: Record<string, unknown>) => string,
  c: Pick<ShiftCoverage, 'open' | 'notCovered'>
): string {
  const parts: string[] = [];
  if (c.open > 0 || c.notCovered === 0) parts.push(t('shifts:openCount', { count: c.open }));
  if (c.notCovered > 0) parts.push(t('shifts:notCoveredCount', { count: c.notCovered }));
  return parts.join(' · ');
}

/**
 * Start within 24 h from now (or already under way): the `shift_dropped.within_24h`
 * flag. Exact instant, same as mobile's `isWithin24hOfStart`.
 */
export function isWithin24hOfStart(
  shift: Pick<CalendarEvent, 'scheduled_date' | 'scheduled_time'>,
  timezone: string,
  now: Date = new Date()
): boolean {
  const mins = parseHm(shift.scheduled_time) ?? 0;
  const start = instantFromNaiveTimeInZone(
    shift.scheduled_date,
    Math.floor(mins / 60),
    mins % 60,
    timezone
  );
  return start.getTime() - now.getTime() <= 24 * 60 * 60 * 1000;
}

// ---------------------------------------------------------------------------
// Optimistic patches (hooks/useShifts) -- same contract as mobile's
// `patchOccurrences`: a `future` action patches only the rows the server moves.
// ---------------------------------------------------------------------------

export interface OccurrenceTarget {
  /** The series root the occurrence belonged to when the action started. */
  rootId: string;
  date: string;
  scope: 'occurrence' | 'future';
  /**
   * For `future`: which rows ride along. A take only moves OPEN rows (a row that
   * someone else holds is an explicit override and keeps its person); a drop or
   * assign moves the rows held by the same person as the tapped one.
   */
  appliesTo: (event: CalendarEvent) => boolean;
}

/** The target of a take (`take`: open rows follow) or a drop / assign (`other`: same holder). */
export function targetFor(
  shift: Pick<CalendarEvent, 'id' | 'parent_event_id' | 'scheduled_date' | 'assigned_to'>,
  scope: 'occurrence' | 'future',
  mode: 'take' | 'other'
): OccurrenceTarget {
  const holder = shift.assigned_to ?? null;
  return {
    rootId: shiftRootId(shift),
    date: shift.scheduled_date,
    scope,
    appliesTo:
      mode === 'take' ? (e) => !e.assigned_to : (e) => (e.assigned_to ?? null) === holder,
  };
}

/** `events` with `patch` applied to every row the target covers; same array when none match. */
export function patchOccurrences(
  events: readonly CalendarEvent[],
  target: OccurrenceTarget,
  patch: Partial<CalendarEvent>
): CalendarEvent[] {
  let changed = false;
  const next = events.map((e) => {
    if (shiftRootId(e) !== target.rootId) return e;
    const hit =
      target.scope === 'future'
        ? e.scheduled_date === target.date ||
          (e.scheduled_date > target.date && target.appliesTo(e))
        : e.scheduled_date === target.date;
    if (!hit) return e;
    changed = true;
    return { ...e, ...patch };
  });
  return changed ? next : (events as CalendarEvent[]);
}

/** Do the viewer's and the recipient's clocks differ on the SHIFT'S date (not today)? */
export function shiftZonesDiffer(
  date: string | null | undefined,
  timezone: string | null
): boolean {
  return (
    !!timezone && timezonesAreDifferent(getDeviceTimezone(), timezone, zoneReferenceInstant(date))
  );
}

// ---------------------------------------------------------------------------
// Display
// ---------------------------------------------------------------------------

export interface ShiftRangeParts {
  start: string;
  /** With the recipient-zone suffix, judged at the END's own date. */
  end: string;
  nextDay: boolean;
}

/** The start / end labels of a shift ("8:00 AM", "2:00 PM CT") and whether it ends the next day. */
export function formatShiftRangeParts(
  shift: Pick<CalendarEvent, 'scheduled_date' | 'scheduled_time' | 'duration_minutes'>,
  tz: string,
  cycle: HourCycle
): ShiftRangeParts {
  const start = shift.scheduled_time ?? '00:00';
  const end = shiftEnd(shift.scheduled_date, start, shift.duration_minutes ?? MIN_SHIFT_MINUTES);
  const startMin = parseHm(start) ?? 0;
  const startLabel = formatTimeOfDay(Math.floor(startMin / 60), startMin % 60, cycle);
  const endMin = parseHm(end.time) ?? 0;
  const endRef = zoneReferenceInstant(end.date);
  const endLabel = `${formatTimeOfDay(Math.floor(endMin / 60), endMin % 60, cycle)}${getTimezoneSuffix(tz, endRef)}`;
  return { start: startLabel, end: endLabel, nextDay: end.nextDay };
}

/** "8:00 AM – 2:00 PM" (the zone is named once, on the end, when it differs from the viewer's). */
export function formatShiftRange(
  shift: Pick<CalendarEvent, 'scheduled_date' | 'scheduled_time' | 'duration_minutes'>,
  tz: string,
  cycle: HourCycle
): string {
  const { start, end } = formatShiftRangeParts(shift, tz, cycle);
  return `${start} – ${end}`;
}

/**
 * The VIEWER's own clock for the same range, or null when the viewer shares the
 * recipient's zone (nothing to disclose).
 */
export function formatShiftRangeViewer(
  shift: Pick<CalendarEvent, 'scheduled_date' | 'scheduled_time' | 'duration_minutes'>,
  tz: string,
  cycle: HourCycle
): string | null {
  const start = shift.scheduled_time ?? '00:00';
  const end = shiftEnd(shift.scheduled_date, start, shift.duration_minutes ?? MIN_SHIFT_MINUTES);
  const device = getDeviceTimezone();
  // Each end is converted at ITS OWN date (an overnight shift can cross a DST change).
  const startRef = zoneReferenceInstant(shift.scheduled_date);
  const endRef = zoneReferenceInstant(end.date);
  if (!timezonesAreDifferent(device, tz, startRef) && !timezonesAreDifferent(device, tz, endRef)) {
    return null;
  }
  // Converted AT THE REAL INSTANT (`wallTimeToInstant`, the cron's Postgres rule), not with
  // the day's noon offset: on a DST-change day a time on the other side of the change was an
  // hour out, and a time inside the spring-forward gap named an hour that never happens.
  // Mirrors mobile `viewerClock`.
  const clock = (hm: string, day: string, at: Date) => {
    const wall = parseHm(hm) ?? 0;
    const instant = wallTimeToInstant(day, `${String(Math.floor(wall / 60)).padStart(2, '0')}:${String(wall % 60).padStart(2, '0')}`, tz);
    const [y, m, d] = day.split('-').map(Number);
    const total = Number.isNaN(instant.getTime())
      ? wall - getTimezoneOffsetMinutes(tz, at) + getTimezoneOffsetMinutes(device, at)
      : Math.round((instant.getTime() - Date.UTC(y, m - 1, d)) / 60000) + getTimezoneOffsetMinutes(device, instant);
    const wrapped = ((total % 1440) + 1440) % 1440;
    return {
      text: formatTimeOfDay(Math.floor(wrapped / 60), wrapped % 60, cycle),
      dayDelta: Math.floor(total / 1440),
    };
  };
  const vs = clock(start, shift.scheduled_date, startRef);
  const ve = clock(end.time, end.date, endRef);
  // A DAY IS NAMED only when the viewer's reading is on another calendar day than the
  // recipient's (the same short weekday as the dual time). The start names its own day; the
  // end names its day whenever it is not the viewer's start day, so "Mon 11:00 PM – Tue 7:00 AM"
  // is never read as one night. A shift that only crosses midnight in the recipient's zone
  // (viewer 0 days apart) keeps no marker; the "next day" tag covers that. Mirrors mobile.
  const marked = vs.dayDelta !== 0 || ve.dayDelta !== 0;
  const endOffset = (end.nextDay ? 1 : 0) + ve.dayDelta;
  const startTag = vs.dayDelta !== 0 ? viewerDayMarker(shift.scheduled_date, vs.dayDelta) : '';
  const endTag =
    marked && endOffset !== vs.dayDelta ? viewerDayMarker(end.date, ve.dayDelta) : '';
  return `${startTag ? `${startTag} ` : ''}${vs.text} – ${endTag ? `${endTag} ` : ''}${ve.text}`;
}

export function shiftDurationHm(minutes: number): { hours: number; minutes: number } {
  return { hours: Math.floor(minutes / 60), minutes: minutes % 60 };
}

// ---------------------------------------------------------------------------
// Analytics enums (identical on mobile). The bucket helpers live in lib/analytics.
// ---------------------------------------------------------------------------

export type ReminderEnum = 'off' | '1h' | '2h' | '4h' | '1d';
export function reminderEnum(lead: number | null | undefined): ReminderEnum {
  switch (lead) {
    case 60:
      return '1h';
    case 120:
      return '2h';
    case 240:
      return '4h';
    case 1440:
      return '1d';
    default:
      return 'off';
  }
}

export type ShiftRecurrenceEnum =
  | 'none'
  | 'daily'
  | 'every_other_day'
  | 'weekly'
  | 'days'
  | 'monthly'
  | 'yearly'
  | 'cycle';
export function recurrenceEnum(
  rule: string | null | undefined,
  days: readonly number[] | null | undefined
): ShiftRecurrenceEnum {
  if (!rule) return 'none';
  if (rule === 'daily') return 'daily';
  if (rule === 'every_other_day') return 'every_other_day';
  if (rule === 'weekly') return days && days.length > 0 ? 'days' : 'weekly';
  if (rule === 'monthly') return 'monthly';
  if (rule === 'yearly') return 'yearly';
  if (rule.startsWith('cycle:')) return 'cycle';
  return 'none';
}

// ---------------------------------------------------------------------------
// Copy helpers
// ---------------------------------------------------------------------------

type TranslateFn = (key: string, opts?: Record<string, unknown>) => string;

/** First letter lower-cased in `language` ("Every day" -> "every day"). */
export function lowerFirst(text: string, language: string): string {
  return text ? text.charAt(0).toLocaleLowerCase(language) + text.slice(1) : text;
}

/**
 * Repeat summary, identical to mobile's detail row: a rule -> `formatRecurrence`
 * ("Daily" / "Weekly" / "Weekly on Mon, Wed"); a repeating row whose rule is
 * not known (child row, root still loading / failed) -> "Repeats"; else "Never".
 * `source` is the row carrying the rule (the series root for a child row).
 * Literal keys only.
 */
export function formatShiftRepeat(
  source: Pick<CalendarEvent, 'recurrence_rule' | 'recurrence_days'> | null,
  repeating: boolean,
  t: TranslateFn,
  weekdayList: (days: readonly number[]) => string
): string {
  const rule = source?.recurrence_rule;
  if (rule === 'daily') return t('shifts:repeat.daily');
  if (rule === 'weekly') {
    const days = source?.recurrence_days;
    const list = days && days.length > 0 ? weekdayList(days) : '';
    if (list) return t('shifts:repeat.weeklyOn', { days: list });
    return t('shifts:repeat.weekly');
  }
  const cy = /^cycle:(\d+):(\d+)$/.exec(rule ?? '');
  if (cy) return t('shifts:repeat.cycle', { on: Number(cy[1]), off: Number(cy[2]) });
  // Every other rule (every other day, monthly, yearly, days on / off) reads through the shared label.
  const shared = formatRecurrenceLabel(
    { recurrence_rule: rule ?? null, recurrence_days: source?.recurrence_days ?? null },
    t
  );
  if (shared && rule !== undefined && rule !== null && !isRawRule(rule, shared)) return shared;
  if (rule || repeating) return t('shifts:repeat.series');
  return t('shifts:repeat.never');
}

/** True when the shared label fell through to the raw rule (an unknown rule), which must never be shown. */
function isRawRule(rule: string, label: string): boolean {
  return label === rule;
}

/** The reminder label ("1 hour before" / "Off"). Literal keys only. */
export function formatShiftReminder(lead: number | null | undefined, t: TranslateFn): string {
  switch (lead) {
    case 60:
      return t('shifts:reminder.h1');
    case 120:
      return t('shifts:reminder.h2');
    case 240:
      return t('shifts:reminder.h4');
    case 1440:
      return t('shifts:reminder.d1');
    default:
      return t('shifts:reminder.off');
  }
}

/**
 * Every lead of a shift, longest first, listed the way the task card's Reminders summary lists several:
 * "1 day before, 1 hour before" / "Off". `null` or empty = Off.
 */
export function formatShiftReminders(leads: readonly number[] | null | undefined, t: TranslateFn): string {
  if (!leads || leads.length === 0) return t('shifts:reminder.off');
  return [...leads]
    .sort((a, b) => b - a)
    .map((m) => formatShiftReminder(m, t))
    .join(', ');
}

/** The picker's short wording ("1 hour" / "Off"), shared by the shift form and the Take dialog. */
export function formatShiftReminderChip(lead: number | null | undefined, t: TranslateFn): string {
  switch (lead) {
    case 60:
      return t('shifts:reminder.chip1h');
    case 120:
      return t('shifts:reminder.chip2h');
    case 240:
      return t('shifts:reminder.chip4h');
    case 1440:
      return t('shifts:reminder.chip1d');
    default:
      return t('shifts:reminder.off');
  }
}

/** "12 hours" / "1 h 30 min" / "45 minutes". Literal keys only. */
export function formatShiftDuration(minutes: number, t: TranslateFn): string {
  const { hours, minutes: mins } = shiftDurationHm(minutes);
  if (hours > 0 && mins > 0) return t('shifts:duration.mixed', { hours, minutes: mins });
  if (hours > 0) return t('shifts:duration.hours', { count: hours });
  return t('shifts:duration.minutes', { count: mins });
}

/** Display name of a member (first name, else the email local part). */
export function memberShortName(m: {
  first_name: string | null;
  email?: string | null;
}): string {
  return m.first_name?.trim() || (m.email ? m.email.split('@')[0] : '');
}

/**
 * The page-level summary line under the Calendar title in Shifts mode (design 2026-11-07, shared copy
 * with mobile): "No shifts today." / "3 shifts · all covered" / "3 shifts · 1 open". Computed from the
 * shifts already loaded for the visible range; `inRange` narrows them to the day / week / month shown.
 */
export function shiftsPageSummary(
  t: (key: string, opts?: Record<string, unknown>) => string,
  shifts: readonly CalendarEvent[],
  opts: {
    view: 'day' | 'week' | 'month';
    /** Day view only: the shown day is today in the recipient's zone. */
    isToday: boolean;
    inRange: (date: string) => boolean;
    timezone: string;
    now?: Date;
  }
): string {
  const visible = shifts.filter((s) => opts.inRange(s.scheduled_date));
  if (visible.length === 0) {
    if (opts.view === 'week') return t('shifts:pageSummary.noneWeek');
    if (opts.view === 'month') return t('shifts:pageSummary.noneMonth');
    return t(opts.isToday ? 'shifts:pageSummary.noneToday' : 'shifts:pageSummary.noneDay');
  }
  const coverage = summariseShifts(visible, opts.timezone, opts.now);
  if (coverage.open === 0 && coverage.notCovered === 0) {
    return t('shifts:pageSummary.covered', { count: visible.length });
  }
  // "open" = unfilled AND not yet ended (ShiftCard's "Not covered" test, recipient zone). Ended unfilled
  // shifts are in the total but neither open nor "all covered".
  if (coverage.open === 0) return t('shifts:pageSummary.count', { count: visible.length });
  return t('shifts:pageSummary.open', {
    count: visible.length,
    open: t('shifts:openCount', { count: coverage.open }),
  });
}
