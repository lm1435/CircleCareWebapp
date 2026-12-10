import type { CreateEventRequest } from '@/api/calendarEvents';
import { assignedToForSave, DEFAULT_DURATION_MINUTES, reminderFlagsForSave } from '@/lib/eventForm';
import { WEB_ENTRY_SOURCE } from '@/utils/entrySource';
import { siblingDosePayload } from '@/utils/firstRunMedication';
import type { FirstRunDraft, FirstRunItemDraft, FirstRunReminderFlags } from '@/lib/firstRunDraft';

/**
 * THE FIRST ITEM'S REQUESTS (1.4.6), built from the draft and nothing else.
 *
 * Typed before the account exists, sent after the circle is created. The bodies must be BYTE-STABLE across
 * retries and reloads: the backend answers 422 IDEMPOTENCY_KEY_REUSED when a key comes back with a different body
 * (middleware/idempotency.ts). So every value comes from the stored draft (the day is frozen at the first send,
 * `sendDate`), keys are written in one fixed order, and nothing reads the clock or the form.
 *
 * Same wire shape as the main add form (AddEventModal) for the same answers: the reminder flags verbatim through
 * `reminderFlagsForSave`, `entry_source: 'form'`, `assigned_to: null` on the assignable types, an appointment's
 * 30-minute default length, a medication's extra times as siblings of the first row (`siblingDosePayload`, one
 * bottle, `refill_group_id`).
 *
 * Times are the circle's clock. A new account's circle takes the owner's time zone, which is the browser's, so the
 * values are sent as typed.
 */

export const DEFAULT_REMINDERS: FirstRunReminderFlags = {
  notifications_enabled: true,
  reminder_at_due: true,
  reminder_24h: false,
  reminder_1h: false,
  reminder_30m: false,
  reminder_15m: false,
};

/** YYYY-MM-DD of `now` in `timeZone` (the browser's by default). */
export function localDateIn(now: Date = new Date(), timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** The item has what it needs to be added: a name, and a time where one is required. */
export function isItemComplete(item: Pick<FirstRunItemDraft, 'type' | 'title' | 'repeat' | 'times' | 'days'>): boolean {
  if (!item.title.trim()) return false;
  if (item.type === 'medication') {
    if (item.repeat === 'as_needed') return true;
    if (item.repeat === 'days_of_week' && (!item.days || item.days.length === 0)) return false;
    return item.times.length > 0;
  }
  if (item.type === 'appointment') return item.times.length === 1;
  return true;
}

/** How many requests the item takes: one per medication time, otherwise one. */
export function requestCount(item: FirstRunItemDraft): number {
  if (item.type === 'medication' && item.repeat !== 'as_needed') return Math.max(1, item.times.length);
  return 1;
}

function sortedDays(days: number[] | undefined): number[] {
  return [...new Set(days ?? [])].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b);
}

/** The next day on or after `date` whose weekday is in `days` (a weekly series cannot start on another day). */
function nextOnWeekdays(date: string, days: number[]): string {
  const [y, m, d] = date.split('-').map(Number);
  const base = Date.UTC(y, m - 1, d);
  for (let i = 0; i < 7; i += 1) {
    const at = new Date(base + i * 86_400_000);
    if (days.includes(at.getUTCDay())) return at.toISOString().slice(0, 10);
  }
  return date;
}

/**
 * The day the item is sent for: the typed day, or today when that day has passed (an email code left overnight),
 * as the forms roll a past start. Computed ONCE and stored (`sendDate`).
 */
export function effectiveSendDate(item: FirstRunItemDraft, today: string): string {
  return item.date < today ? today : item.date;
}

/** The FIRST request (a medication's first time, or the appointment / task). */
export function primaryBody(item: FirstRunItemDraft, sendDate: string): CreateEventRequest {
  const title = item.title.trim();
  const time = item.times[0] ?? '';
  const flags = reminderFlagsForSave(
    {
      reminder_at_due: item.reminders.reminder_at_due,
      reminder_24h: item.reminders.reminder_24h,
      reminder_1h: item.reminders.reminder_1h,
      reminder_30m: item.reminders.reminder_30m,
      reminder_15m: item.reminders.reminder_15m,
    },
    item.reminders.notifications_enabled,
    item.type === 'medication' || time !== ''
  );

  if (item.type === 'medication') {
    if (item.repeat === 'as_needed') {
      const reason = item.asNeededReason?.trim();
      const body: CreateEventRequest = {
        event_type: 'medication',
        title,
        scheduled_date: sendDate,
        // As-needed medications have no schedule, so no reminders (mobile twin sends false).
        notifications_enabled: false,
        medication_name: title,
        as_needed: true,
        entry_source: WEB_ENTRY_SOURCE,
      };
      if (item.dosage?.trim()) body.medication_dosage = item.dosage.trim();
      if (reason) body.as_needed_reason = reason;
      return body;
    }
    let date = sendDate;
    // Custom… (mobile parity): Once is a single dose (no rule, no end); the others are stored rules.
    const once = item.repeat === 'once';
    let rule: string =
      item.repeat === 'weekly' ||
      item.repeat === 'every_other_day' ||
      item.repeat === 'monthly' ||
      item.repeat === 'yearly'
        ? item.repeat
        : 'daily';
    let days: number[] | undefined;
    if (item.repeat === 'days_of_week') {
      days = sortedDays(item.days);
      if (days.length === 7) rule = 'daily';
      else {
        rule = 'weekly';
        date = nextOnWeekdays(sendDate, days);
      }
    }
    const body: CreateEventRequest = {
      event_type: 'medication',
      title,
      scheduled_date: date,
      scheduled_time: time,
      notifications_enabled: item.reminders.notifications_enabled,
      ...flags,
      ...(once ? {} : { recurrence_rule: rule }),
    };
    // An end date earlier than the (rolled) start would make an empty series: dropped, as the forms do.
    if (!once && item.endDate && item.endDate >= date) body.recurrence_end_date = item.endDate;
    if (rule === 'weekly' && days) body.recurrence_days = days;
    body.medication_name = title;
    if (item.dosage?.trim()) body.medication_dosage = item.dosage.trim();
    body.entry_source = WEB_ENTRY_SOURCE;
    return body;
  }

  const body: CreateEventRequest = {
    event_type: item.type,
    title,
    scheduled_date: sendDate,
  };
  if (time) body.scheduled_time = time;
  if (item.type === 'appointment' && time) body.duration_minutes = DEFAULT_DURATION_MINUTES;
  body.notifications_enabled = item.reminders.notifications_enabled;
  Object.assign(body, flags);
  const assigned = assignedToForSave(item.type, null);
  if (assigned !== undefined) body.assigned_to = assigned;
  body.entry_source = WEB_ENTRY_SOURCE;
  return body;
}

/** Request `index` (0 = primary). Extra medication times need the first row's id. */
export function bodyAt(
  item: FirstRunItemDraft,
  sendDate: string,
  index: number,
  primaryEventId?: string
): CreateEventRequest {
  const primary = primaryBody(item, sendDate);
  if (index === 0) return primary;
  if (!primaryEventId) throw new Error('first run: an extra dose time needs the first row id');
  return siblingDosePayload(primary, {
    scheduledTime: item.times[index],
    scheduledDate: primary.scheduled_date,
    recurrenceEndDate: primary.recurrence_end_date ?? undefined,
    refillGroupId: primaryEventId,
  });
}

/** Analytics shape for `first_run_item_drafted` (no text). */
export function draftedProps(item: FirstRunItemDraft): {
  itemType: FirstRunItemDraft['type'];
  hasTime: boolean;
  doseCount: number;
  asNeeded: boolean;
} {
  const asNeeded = item.type === 'medication' && item.repeat === 'as_needed';
  return {
    itemType: item.type,
    hasTime: !asNeeded && item.times.length > 0,
    doseCount: item.type === 'medication' && !asNeeded ? item.times.length : 0,
    asNeeded,
  };
}

/** True when the draft still owes item requests. */
export function itemsOwed(draft: FirstRunDraft): boolean {
  return !!draft.item && draft.sentCount < requestCount(draft.item);
}
