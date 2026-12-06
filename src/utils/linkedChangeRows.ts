import type { CalendarEvent, CreateEventRequest } from '@/api/calendarEvents';
import { formatDateForDisplay } from '@/components/calendar/dateMath';
import { formatRecurrenceLabel } from '@/components/calendar/recurrenceLabel';
import { reminderSummary, reminderSummaryText } from '@/lib/reminderSummary';
import {
  type LinkedEditQuestion,
  type LinkedEditChange,
  type LinkedTimeBefore,
  openedScheduleChanges,
} from '@/utils/linkedMedicationEdit';
import { noBreakTime } from '@/utils/medicationLinkCopy';
import { joinTimes, type FirstDayGroup } from '@/utils/medicationScheduleChange';

/**
 * THE "WHAT CHANGES" LIST of the change question (1.4.6, owner approval 12-05,
 * docs/mocks-146/edit-times/13-change-sheet-*): one flat list, old → new, one row per changed field. A row is split
 * by time ONLY when the linked times' old values differ. Same rules on mobile.
 */

/** The prescription values of one time (the list never carries them: they are read per time). */
export type TimeDetails = Partial<
  Record<'prescriber_name' | 'pharmacy_name' | 'pharmacy_phone' | 'rx_number', string | null>
>;

export interface ChangeLine {
  /** Set only when the old values differ per time. */
  time: string | null;
  from: string;
  to: string;
}

export type OpenedOnlyField =
  | 'repeat'
  | 'ends'
  | 'firstDays'
  | 'time'
  | 'start'
  | 'track_refills'
  | 'quantity_in_bottle'
  | 'quantity_remaining'
  | 'pills_per_dose'
  | 'alert_days_before';

export interface ChangeRow {
  /** The second group: what changes on the OPENED time alone (never copied by "All"). */
  field: LinkedEditChange['field'] | OpenedOnlyField;
  label: string;
  /** Empty for the photo row. */
  lines: ChangeLine[];
}

export interface ChangeRowContext {
  /** The `calendar` namespace `t`. */
  t: (key: string, options?: Record<string, unknown>) => string;
  clock: (x: { time: string | null; name: string }) => string;
  locale: string;
  /** By series root id. A time whose details could not be read is left out of those rows' old values. */
  details: Readonly<Record<string, TimeDetails | undefined>>;
}

/** Literal keys (no template) so the translation audit sees every one. */
function labelOf(field: LinkedEditChange['field'], t: ChangeRowContext['t']): string {
  switch (field) {
    case 'name':
      return t('linkedEdit.fieldName');
    case 'dose':
      return t('linkedEdit.fieldDose');
    case 'repeat':
      return t('linkedEdit.fieldRepeat');
    case 'ends':
      return t('linkedEdit.fieldEnds');
    case 'reminders':
      return t('linkedEdit.fieldReminders');
    case 'prescriber':
      return t('linkedEdit.fieldPrescriber');
    case 'pharmacy':
      return t('linkedEdit.fieldPharmacy');
    case 'pharmacyPhone':
      return t('linkedEdit.fieldPharmacyPhone');
    case 'rxNumber':
      return t('linkedEdit.fieldRxNumber');
    case 'instructions':
      return t('linkedEdit.fieldInstructions');
    case 'photo':
      return t('linkedEdit.fieldPhoto');
  }
}

const DETAIL_COLUMN = {
  prescriber: 'prescriber_name',
  pharmacy: 'pharmacy_name',
  pharmacyPhone: 'pharmacy_phone',
  rxNumber: 'rx_number',
} as const;

export function repeatLabel(
  row: Pick<CalendarEvent, 'recurrence_rule' | 'recurrence_days'>,
  ctx: Pick<ChangeRowContext, 't' | 'locale'>
): string {
  return formatRecurrenceLabel(row, ctx.t, ctx.locale) ?? ctx.t('addEvent.recurrence.never');
}

export function longDate(day: string, locale: string): string {
  return noBreakTime(
    formatDateForDisplay(day.slice(0, 10), { month: 'short', day: 'numeric', year: 'numeric' }, locale)
  );
}

function reminderText(row: Partial<CalendarEvent>, ctx: ChangeRowContext): string {
  return reminderSummaryText(
    ctx.t,
    reminderSummary({
      eventType: 'medication',
      notificationsEnabled: row.notifications_enabled !== false,
      reminderAtDue: row.reminder_at_due !== false,
      reminder24h: row.reminder_24h === true,
      reminder1h: row.reminder_1h === true,
      reminder30m: row.reminder_30m === true,
      reminder15m: row.reminder_15m === true,
    }),
    ctx.locale
  );
}

/** One time's old and new value of `field`, as shown. `null` = its old value is unknown. */
function valuesOf(
  field: Exclude<LinkedEditChange['field'], 'photo'>,
  question: LinkedEditQuestion,
  before: LinkedTimeBefore,
  ctx: ChangeRowContext
): { from: string; to: string } | null {
  const { patch } = question;
  const { row } = before;
  const text = (v: string | null | undefined, none = ctx.t('linkedEdit.none')) => (v ?? '').trim() || none;
  switch (field) {
    case 'name':
      return { from: before.name.trim(), to: text(patch.medication_name) };
    case 'dose': {
      const none = ctx.t('linkedEdit.noDose');
      return { from: text(row.medication_dosage, none), to: text(patch.medication_dosage, none) };
    }
    case 'repeat': {
      const next = question.schedule;
      return {
        from: repeatLabel(row, ctx),
        to: repeatLabel({ recurrence_rule: next?.rule ?? null, recurrence_days: next?.days ?? null }, ctx),
      };
    }
    case 'ends': {
      const end = (v: string | null | undefined) => (v ? longDate(v, ctx.locale) : ctx.t('linkedEdit.noEndDate'));
      return { from: end(row.recurrence_end_date), to: end(question.schedule?.endDate) };
    }
    case 'reminders':
      // One new value for the row: the opened time with this save's flags (mobile parity).
      return {
        from: reminderText(row, ctx),
        to: reminderText({ ...question.before[0].row, ...patch } as Partial<CalendarEvent>, ctx),
      };
    case 'instructions':
      return { from: text(row.description), to: text(patch.description) };
    default: {
      const column = DETAIL_COLUMN[field];
      const stored = ctx.details[before.rootId];
      return stored ? { from: text(stored[column]), to: text(patch[column]) } : null;
    }
  }
}

export function linkedChangeRows(question: LinkedEditQuestion, ctx: ChangeRowContext): ChangeRow[] {
  return question.changes.map(({ field }) => {
    const label = labelOf(field, ctx.t);
    if (field === 'photo') return { field, label, lines: [] };
    const known = question.before.flatMap((before) => {
      const values = valuesOf(field, question, before, ctx);
      return values ? [{ before, values }] : [];
    });
    // Nothing readable (the details could not be loaded): the new value alone is still true.
    if (known.length === 0) {
      const column = DETAIL_COLUMN[field as keyof typeof DETAIL_COLUMN];
      return {
        field,
        label,
        lines: [{ time: null, from: '', to: (question.patch[column] ?? '').trim() || ctx.t('linkedEdit.none') }],
      };
    }
    const first = known[0].values;
    // "200mg" and "200 mg" are one dose.
    const key = (v: string) => (field === 'dose' ? v.replace(/\s+/g, '').toLowerCase() : v);
    const same = known.every((x) => key(x.values.from) === key(first.from));
    return {
      field,
      label,
      // A time that already has the new value does not change: it gets no line.
      lines: same
        ? [{ time: null, ...first }]
        : known
            .filter((x) => x.values.from !== x.values.to)
            .map(({ before, values }) => ({ time: noBreakTime(ctx.clock(before)), ...values })),
    };
  });
}

/** The opened time's stored values the form was filled from (the pill fields come from its hydration). */
export interface OpenedStored {
  /** The series' repeat and end (an occurrence carries none of its own). */
  recurrence_rule?: string | null;
  recurrence_days?: number[] | null;
  recurrence_end_date?: string | null;
  scheduled_date?: string | null;
  track_refills?: boolean | null;
  quantity_in_bottle?: number | null;
  quantity_remaining?: number | null;
  pills_per_dose?: number | null;
  alert_days_before?: number | null;
}

/**
 * What this save changes on the OPENED time alone: its time, start date and the pill count settings (the repeat and
 * end date are rows of the question itself, 1.4.6 H20). Listed so
 * nothing saves unseen; each header names the opened time ("Time, 8:00 AM only"). An absent key never counts.
 * Mobile `linkedOpenedOnlyRows`.
 */
export function openedOnlyRows(
  question: LinkedEditQuestion,
  data: Partial<CreateEventRequest>,
  stored: OpenedStored,
  ctx: ChangeRowContext,
  /** 1.4.6 H20: list repeat and end date here too (a save with no schedule request: repeat turned off, one-off made a repeat). */
  includeSchedule = false
): ChangeRow[] {
  const own = noBreakTime(ctx.clock(question.own));
  const rows: ChangeRow[] = [];
  const add = (field: OpenedOnlyField, name: string, from: string, to: string) =>
    rows.push({
      field,
      label: ctx.t('linkedEdit.openedOnly', { field: name, time: own }),
      lines: [{ time: null, from, to }],
    });
  const schedule = includeSchedule
    ? openedScheduleChanges(data, {
        recurrence_rule: stored.recurrence_rule ?? null,
        recurrence_days: stored.recurrence_days ?? null,
        recurrence_end_date: stored.recurrence_end_date ?? null,
      })
    : { repeat: false, ends: false };
  if (schedule.repeat) {
    const rule = data.recurrence_rule === undefined ? stored.recurrence_rule : data.recurrence_rule;
    const days = data.recurrence_days === undefined ? stored.recurrence_days : data.recurrence_days;
    add(
      'repeat',
      ctx.t('linkedEdit.fieldRepeat'),
      repeatLabel({ recurrence_rule: stored.recurrence_rule ?? null, recurrence_days: stored.recurrence_days ?? null }, ctx),
      repeatLabel({ recurrence_rule: rule ?? null, recurrence_days: days ?? null }, ctx)
    );
  }
  if (schedule.ends) {
    const end = (v: string | null | undefined) => (v ? longDate(v, ctx.locale) : ctx.t('linkedEdit.noEndDate'));
    add('ends', ctx.t('linkedEdit.fieldEnds'), end(stored.recurrence_end_date), end(data.recurrence_end_date));
  }
  const clockText = (time: string | null) =>
    time ? noBreakTime(ctx.clock({ time, name: question.own.name })) : ctx.t('linkedEdit.none');
  const next = data.scheduled_time;
  if (next && next.slice(0, 5) !== (question.own.time ?? '').slice(0, 5)) {
    add('time', ctx.t('linkedEdit.fieldTime'), clockText(question.own.time), clockText(next));
  }
  const start = data.scheduled_date?.slice(0, 10);
  const oldStart = stored.scheduled_date?.slice(0, 10);
  if (start && oldStart && start !== oldStart) {
    add('start', ctx.t('linkedEdit.fieldStarts'), longDate(oldStart, ctx.locale), longDate(start, ctx.locale));
  }
  const onOff = (v: boolean) => (v ? ctx.t('linkedEdit.on') : ctx.t('linkedEdit.off'));
  if (data.track_refills !== undefined && data.track_refills !== !!stored.track_refills) {
    add('track_refills', ctx.t('linkedEdit.fieldTrackRefills'), onOff(!!stored.track_refills), onOff(data.track_refills));
  }
  const counts = [
    ['quantity_in_bottle', ctx.t('linkedEdit.fieldPillsInBottle')],
    ['quantity_remaining', ctx.t('linkedEdit.fieldPillsRemaining')],
    ['pills_per_dose', ctx.t('linkedEdit.fieldPillsPerDose')],
    ['alert_days_before', ctx.t('linkedEdit.fieldAlertDays')],
  ] as const;
  for (const [key, name] of counts) {
    const value = data[key];
    const old = stored[key];
    if (value === undefined || value === null || Number(value) === (old == null ? NaN : Number(old))) continue;
    add(key, name, old == null ? ctx.t('linkedEdit.none') : String(old), String(value));
  }
  return rows;
}

/**
 * 1.4.6 H20: when the new repeat starts for each time, in the SERVER's words (mobile `linkedFirstDayRow`). The days
 * come from the dry-run answer (`firstDayGroups`), never from the app's own date arithmetic.
 */
export function firstDayRow(groups: readonly FirstDayGroup[] | null, ctx: ChangeRowContext): ChangeRow | null {
  if (!groups || groups.length === 0) return null;
  const dayText = (g: FirstDayGroup): string => {
    switch (g.when) {
      case 'today':
        return ctx.t('linkedEdit.fromToday');
      case 'tomorrow':
        return ctx.t('linkedEdit.fromTomorrow');
      case 'date':
        return ctx.t('linkedEdit.fromDate', { date: longDate(g.date as string, ctx.locale) });
      default:
        return ctx.t('linkedEdit.noDoseAhead');
    }
  };
  return {
    field: 'firstDays',
    label: ctx.t('linkedEdit.startsLabel'),
    lines: groups.map((g) => ({
      time: joinTimes(g.clocks.map((c) => noBreakTime(ctx.clock({ time: c, name: '' }))), ctx.t('linkedEdit.and')),
      from: '',
      to: dayText(g),
    })),
  };
}
