import type { CalendarEvent, CreateEventRequest } from '@/api/calendarEvents';
import { getMedicationGroupId, getSameDoseLinkedTimes, indexSeriesContent } from '@/utils/medicationGrouping';
import { addDays, daysBetween, getDayOfWeek } from '@/components/calendar/dateMath';

/**
 * EDIT MEDICATION, WHAT TIME? (1.4.6, owner approval 12-05, "V2", docs/mocks-146/edit-times/).
 * Same rules on mobile (`mobile/src/utils/medicationEditTimes.ts`).
 *
 * The edit form shows every time of the medication: the opened one ("Editing 8:00 AM", moved with Change time),
 * the other linked times ("Also taken at", each with Discontinue) and "Add a time". NOTHING IS SENT BEFORE SAVE:
 * the list only holds pending changes, with Undo.
 *
 *   - Removing a time is ALWAYS a discontinue (medication-status, scope 'series'), never a DELETE: its history
 *     stays and it can be reactivated. The opened time is not removable here.
 *   - A new time points at the link's MAIN row (`refill_group_id` = the group id), holds no pill count of its own,
 *     and starts today or with its next dose (the server rolls a past time to the next day).
 *   - Adding back a time that was discontinued REACTIVATES that row (one row per time, its history kept).
 *   - The cap counts active times plus pending adds minus pending discontinues: at most 4.
 */
export const MAX_DOSE_TIMES = 4;

/** One dose time of the medication, as the list shows it. */
export interface EditTimeRow {
  /** The series root (the id the per-row request goes to). */
  rootId: string;
  /** The recipient's `HH:MM`. */
  clock: string;
  /** Its own dose ('' = none). */
  dose: string;
  /** Its own name. */
  name: string;
  /** The link's main row (holds the pill count). */
  isMain: boolean;
  /** Its own repeat end ('' = none). A stopped time whose end has passed would come back with no doses. */
  endDate: string;
}

export interface EditTimesFacts {
  /** The opened time's series root. */
  ownRootId: string;
  /** The link's main row: what a new time points at (`refill_group_id`). */
  groupId: string;
  /** The other ACTIVE linked times (any dose), in clock order. */
  others: EditTimeRow[];
  /** Discontinued times of the same link: adding one of their clocks back reactivates it. */
  stopped: EditTimeRow[];
}

const clockOf = (time: string | null | undefined): string => (time ?? '').slice(0, 5);

function rowOf(rootId: string, s: CalendarEvent, groupId: string): EditTimeRow {
  return {
    rootId,
    clock: clockOf(s.scheduled_time),
    dose: (s.medication_dosage ?? '').trim(),
    name: s.medication_name || s.title || '',
    isMain: rootId === groupId,
    endDate: (s.recurrence_end_date ?? '').slice(0, 10),
  };
}

/**
 * `null` = the times are UNKNOWN (no roster, the roster does not hold this medication, an as-needed or stopped
 * medication): the form then shows the opened time alone and offers no list (it never guesses).
 */
export function editTimesFacts(
  roster: readonly CalendarEvent[] | null | undefined,
  med: CalendarEvent,
  recipientToday: string
): EditTimesFacts | null {
  if (!roster || med.event_type !== 'medication' || med.as_needed) return null;
  const ownRootId = med.parent_event_id ?? med.id;
  const content = indexSeriesContent(roster);
  const own = content.get(ownRootId);
  if (!own || own.discontinued_at) return null;
  const times = getSameDoseLinkedTimes(roster, med, recipientToday, { anyDose: true });
  if (!times || !times.some((x) => x.rootId === ownRootId)) return null;
  const groupId = getMedicationGroupId(own, content);
  const others = times
    .filter((x) => x.rootId !== ownRootId && x.time)
    .map((x) => rowOf(x.rootId, content.get(x.rootId) as CalendarEvent, groupId));
  const stopped: EditTimeRow[] = [];
  for (const [rootId, s] of content) {
    if (rootId === ownRootId || s.event_type !== 'medication' || s.as_needed || !s.discontinued_at) continue;
    if (!s.scheduled_time || getMedicationGroupId(s, content) !== groupId) continue;
    stopped.push(rowOf(rootId, s, groupId));
  }
  const byClock = (a: EditTimeRow, b: EditTimeRow) =>
    a.clock < b.clock ? -1 : a.clock > b.clock ? 1 : a.rootId < b.rootId ? -1 : 1;
  return { ownRootId, groupId, others: others.sort(byClock), stopped: stopped.sort(byClock) };
}

/** What the list holds before Save. */
export interface PendingTimes {
  /** Other times marked Discontinue (series root ids). */
  discontinue: readonly string[];
  /** Times added (recipient `HH:MM`). */
  adds: readonly string[];
}

export const NO_PENDING_TIMES: PendingTimes = { discontinue: [], adds: [] };

export function hasPendingTimes(pending: PendingTimes): boolean {
  return pending.discontinue.length > 0 || pending.adds.length > 0;
}

/** Active times after Save: the opened one, the others not being discontinued, and the adds. */
export function timesAfter(facts: EditTimesFacts, pending: PendingTimes): number {
  return 1 + facts.others.filter((o) => !pending.discontinue.includes(o.rootId)).length + pending.adds.length;
}

export function timesFull(facts: EditTimesFacts, pending: PendingTimes): boolean {
  return timesAfter(facts, pending) >= MAX_DOSE_TIMES;
}

/**
 * Is `clock` already one of the medication's times that STAY (the opened one excepted when `ignoreOwn`)? A time is
 * never in the list twice: Change time and Add a time both refuse it.
 */
export function clockInUse(
  facts: EditTimesFacts,
  pending: PendingTimes,
  ownClock: string,
  clock: string,
  options: { ignoreOwn?: boolean } = {}
): boolean {
  const hhmm = clockOf(clock);
  if (!hhmm) return false;
  if (!options.ignoreOwn && clockOf(ownClock) === hhmm) return true;
  // A time pending Discontinue leaves at Save, so its clock is free (mobile `changeTimeAllowed`).
  return (
    facts.others.some((o) => o.clock === hhmm && !pending.discontinue.includes(o.rootId)) ||
    pending.adds.some((a) => clockOf(a) === hhmm)
  );
}

export type AddTimeResult =
  | { kind: 'added'; pending: PendingTimes }
  /** The clock was a time pending Discontinue: adding it back just undoes that. */
  | { kind: 'undone'; pending: PendingTimes }
  | { kind: 'duplicate' }
  | { kind: 'full' };

export function addTime(facts: EditTimesFacts, pending: PendingTimes, ownClock: string, clock: string): AddTimeResult {
  const hhmm = clockOf(clock);
  if (!hhmm || clockOf(ownClock) === hhmm) return { kind: 'duplicate' };
  const other = facts.others.find((o) => o.clock === hhmm);
  if (other) {
    if (!pending.discontinue.includes(other.rootId)) return { kind: 'duplicate' };
    return {
      kind: 'undone',
      pending: { ...pending, discontinue: pending.discontinue.filter((id) => id !== other.rootId) },
    };
  }
  if (pending.adds.some((a) => clockOf(a) === hhmm)) return { kind: 'duplicate' };
  if (timesFull(facts, pending)) return { kind: 'full' };
  return { kind: 'added', pending: { ...pending, adds: [...pending.adds, hhmm].sort() } };
}

/** What Save sends for the times, in this order: discontinues (before the edit), then reactivations and creates. */
export interface TimesPlan {
  discontinue: EditTimeRow[];
  /** Added clocks that were discontinued times of this link: medication-status `discontinued: false`. */
  reactivate: EditTimeRow[];
  /** Added clocks that are new rows (recipient `HH:MM`). */
  create: string[];
  timesBefore: number;
  timesAfter: number;
}

/**
 * The requests Save sends, against the FRESH facts read at Save (mobile `planEditTimes`). A pending stop whose row is
 * no longer listed is dropped; an add whose time is now live (someone else added it) is not sent again. `null` = the
 * cap would be passed (someone else added times meanwhile): nothing is sent.
 */
export function planTimes(
  facts: EditTimesFacts,
  pending: PendingTimes,
  /** The opened time as this save leaves it. */
  openedClock = ''
): TimesPlan | null {
  const discontinue = facts.others.filter((o) => pending.discontinue.includes(o.rootId));
  const reactivate: EditTimeRow[] = [];
  const create: string[] = [];
  const kept = facts.others.filter((o) => !pending.discontinue.includes(o.rootId));
  for (const clock of pending.adds) {
    if (clockOf(clock) === clockOf(openedClock) || kept.some((o) => o.clock === clockOf(clock))) continue;
    const back = facts.stopped.find((s) => s.clock === clockOf(clock) && !reactivate.includes(s));
    if (back) reactivate.push(back);
    else create.push(clockOf(clock));
  }
  const before = 1 + facts.others.length;
  const after = 1 + kept.length + reactivate.length + create.length;
  if (after > MAX_DOSE_TIMES && after > before) return null;
  return { discontinue, reactivate, create, timesBefore: before, timesAfter: after };
}

/** The fields a new time copies from the form (the opened time as it will be saved). */
export type NewTimeBase = Pick<
  CreateEventRequest,
  | 'title'
  | 'medication_name'
  | 'medication_dosage'
  | 'rxcui'
  | 'recurrence_rule'
  | 'recurrence_days'
  | 'recurrence_end_date'
  | 'notifications_enabled'
  | 'reminder_at_due'
  | 'reminder_24h'
  | 'reminder_1h'
  | 'reminder_30m'
  | 'reminder_15m'
  | 'description'
  | 'prescriber_name'
  | 'pharmacy_name'
  | 'pharmacy_phone'
  | 'rx_number'
  | 'entry_source'
>;

/**
 * A NEW time's create body: the form's name, dose, repeat, end, reminders and details, its own clock, starting
 * `startDate` (today, or the opened series' later start), pointing at the link's main row. No pill count of its own
 * (`track_refills: false`, no quantities): the bottle is the main row's. A cleared (null) or blank field is left
 * out: a create never sends null or an empty detail.
 */
export function newTimePayload(
  base: NewTimeBase,
  clock: string,
  startDate: string,
  groupId: string
): CreateEventRequest {
  if (!groupId) throw new Error('newTimePayload: a new time needs the link main row id');
  const body: CreateEventRequest = {
    event_type: 'medication',
    title: base.title,
    scheduled_date: startDate,
    scheduled_time: clockOf(clock),
    refill_group_id: groupId,
    track_refills: false,
  } as CreateEventRequest;
  const copy = body as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(base)) {
    if (key === 'title' || value === null || value === undefined) continue;
    if (typeof value === 'string' && value.trim() === '') continue;
    copy[key] = value;
  }
  return body;
}

/**
 * RETRY SAFETY (rule: every write retries): before a new time is created again, is there already an active row of
 * this link at that clock (a first try that landed with its answer lost)? Then it is not sent twice.
 */
export function timeAlreadySaved(
  roster: readonly CalendarEvent[] | null | undefined,
  groupId: string,
  clock: string
): boolean {
  if (!roster) return false;
  const content = indexSeriesContent(roster);
  for (const [, s] of content) {
    if (s.event_type !== 'medication' || s.discontinued_at || s.as_needed) continue;
    if (clockOf(s.scheduled_time) !== clockOf(clock)) continue;
    if (getMedicationGroupId(s, content) === groupId) return true;
  }
  return false;
}

function daysInMonth(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

/** Does the series that started `start` with `rule` have a dose on `day`? (Mobile `dateMatchesRecurrence`.) */
function doseDay(day: string, start: string, rule: string, days: readonly number[] | null | undefined): boolean {
  if (day < start) return false;
  const [y, m, d] = day.split('-').map(Number);
  const [, sm, sd] = start.split('-').map(Number);
  switch (rule) {
    case 'daily':
      return true;
    case 'every_other_day':
      return daysBetween(start, day) % 2 === 0;
    case 'weekly': {
      const set = days && days.length > 0 ? days : [getDayOfWeek(start)];
      return set.includes(getDayOfWeek(day));
    }
    case 'monthly':
      return d === Math.min(sd, daysInMonth(y, m));
    case 'yearly':
      return m === sm && d === Math.min(sd, daysInMonth(y, m));
    default: {
      const custom = /^custom:(\d+)$/.exec(rule);
      if (custom && Number(custom[1]) > 0) return daysBetween(start, day) % Number(custom[1]) === 0;
      const cycle = /^cycle:(\d+):(\d+)$/.exec(rule);
      if (cycle) {
        const period = Number(cycle[1]) + Number(cycle[2]);
        return period > 0 && daysBetween(start, day) % period < Number(cycle[1]);
      }
      return true;
    }
  }
}

/**
 * The repeat anchor (`schedule_anchor_date`) a new time is measured from: the first source that has one (the series
 * ROOT first), else null (a medication nobody has edited the repeat of).
 */
export function scheduleAnchorFor(
  ...sources: ReadonlyArray<{ schedule_anchor_date?: string | null } | null | undefined>
): string | null {
  for (const s of sources) if (s?.schedule_anchor_date) return s.schedule_anchor_date;
  return null;
}

/**
 * The day a NEW time starts (mobile `newTimeStartDate`): the medication's first dose day from today on, on the opened
 * time's own pattern and start day, so it doses on the same days as the others. Never before today (no past "not
 * marked" doses); the server still rolls a today start whose time has passed to the next dose. A cycle starts with
 * the next cycle, so its on and off days stay in step. A one-off medication whose day has passed starts today.
 */
export function newTimeStartDate(input: {
  startDate: string;
  /** The repeat's anchor (`schedule_anchor_date`), when the medication has one: the offsets measure from it, not from `startDate`. */
  anchorDate?: string | null;
  rule: string | null | undefined;
  days?: readonly number[] | null;
  endDate?: string | null;
  today: string;
}): string {
  const { rule, days, endDate, today } = input;
  const startDate = input.anchorDate || input.startDate;
  const from = startDate > today ? startDate : today;
  if (!rule) return from;
  const cycle = /^cycle:(\d+):(\d+)$/.exec(rule);
  if (cycle) {
    const period = Number(cycle[1]) + Number(cycle[2]);
    if (period > 0) {
      const offset = ((daysBetween(startDate, from) % period) + period) % period;
      return offset === 0 ? from : addDays(from, period - offset);
    }
  }
  let day = from;
  for (let i = 0; i < 366 * 2; i += 1) {
    if (endDate && day > endDate) return from;
    if (doseDay(day, startDate, rule, days)) return day;
    day = addDays(day, 1);
  }
  return from;
}

/**
 * ADD BACK = REACTIVATE (1.4.6): the row keeps its own repeat end. One that has already passed (recipient's today)
 * would come back with no doses at all, so it takes the opened time's end instead (`null` = none). A future end, or
 * none, is left alone. Only the end moves: past doses and the start are never rewritten. `undefined` = no change.
 */
export function reactivatedEndDate(
  row: Pick<EditTimeRow, 'endDate'>,
  openedEnd: string | null | undefined,
  recipientToday: string
): string | null | undefined {
  if (!row.endDate || row.endDate >= recipientToday) return undefined;
  // The opened time's end, unless it is missing or itself past (then none: a past end would leave no doses).
  const opened = openedEnd ? openedEnd.slice(0, 10) : '';
  const next = opened && opened >= recipientToday ? opened : null;
  return next === row.endDate ? undefined : next;
}

/**
 * The live row of this link at `clock` (a create whose answer was lost may have saved), read from the FRESH roster;
 * `null` = none found. Mobile `liveTimeInLink`.
 */
export function liveTimeInLink(
  roster: readonly CalendarEvent[] | null | undefined,
  groupId: string,
  clock: string
): string | null {
  if (!roster) return null;
  const content = indexSeriesContent(roster);
  for (const [rootId, s] of content) {
    if (s.event_type !== 'medication' || s.as_needed || s.discontinued_at) continue;
    if (getMedicationGroupId(s, content) !== groupId) continue;
    if (clockOf(s.scheduled_time) === clockOf(clock)) return rootId;
  }
  return null;
}
