/**
 * Recurrence date-matching helpers for the web app. Ported from `backend/src/utils/recurrence.ts` (same file as
 * `mobile/src/utils/recurrence.ts`). All helpers operate on ISO date strings ("YYYY-MM-DD"), never local Dates.
 */

// ---------------------------------------------------------------------------
// Date-string helpers (always UTC, timezone-safe)
// ---------------------------------------------------------------------------

/** Parse "YYYY-MM-DD" → Date at UTC noon (avoids any DST / offset edge). */
function toUTCNoon(dateStr: string): Date {
  return new Date(dateStr + 'T12:00:00Z');
}

/** Day-of-week for a date string. 0 = Sunday … 6 = Saturday. */
export function getUTCDayOfWeek(dateStr: string): number {
  return toUTCNoon(dateStr).getUTCDay();
}

/** Add `n` days to a date string → new "YYYY-MM-DD". */
export function addDays(dateStr: string, n: number): string {
  const d = toUTCNoon(dateStr);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().split('T')[0];
}

/** Whole-day difference (endStr − startStr). */
export function daysBetween(startStr: string, endStr: string): number {
  return Math.round(
    (toUTCNoon(endStr).getTime() - toUTCNoon(startStr).getTime()) / (1000 * 60 * 60 * 24),
  );
}

/** Day-of-month for a date string (1–31). */
export function getUTCDayOfMonth(dateStr: string): number {
  return toUTCNoon(dateStr).getUTCDate();
}

/** Month for a date string (0–11). */
export function getUTCMonth(dateStr: string): number {
  return toUTCNoon(dateStr).getUTCMonth();
}

/** Full year for a date string. */
export function getUTCYear(dateStr: string): number {
  return toUTCNoon(dateStr).getUTCFullYear();
}

/** Number of days in a given month (28–31). */
export function daysInMonth(year: number, month0: number): number {
  return new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
}

// ---------------------------------------------------------------------------
// Recurrence matching (mirrors Backend dateMatchesRecurrence + is_recurrence_date)
// ---------------------------------------------------------------------------

/**
 * Does `dateStr` match the recurrence pattern anchored at `startDateStr`?
 *
 * Handles: daily, every_other_day, weekly (with null-days fallback to the
 * start-date weekday), monthly, yearly, custom:N (every N days) and
 * cycle:N:M (N days on, M days off).
 *
 * @param skipStartDate  When true the start date itself is excluded.
 */
export function dateMatchesRecurrence(
  dateStr: string,
  startDateStr: string,
  recurrenceRule: string | null | undefined,
  recurrenceDays?: number[] | null,
  skipStartDate: boolean = false,
): boolean {
  // Non-recurring → exact-date match only
  if (!recurrenceRule) {
    return dateStr === startDateStr;
  }

  // Before the start date → never matches
  if (dateStr < startDateStr) return false;

  // Optionally skip the start date itself
  if (skipStartDate && dateStr === startDateStr) return false;

  switch (recurrenceRule) {
    case 'daily':
      return true;

    case 'every_other_day': {
      const diff = daysBetween(startDateStr, dateStr);
      return diff % 2 === 0;
    }

    case 'weekly': {
      const dayOfWeek = getUTCDayOfWeek(dateStr);
      const days =
        recurrenceDays && recurrenceDays.length > 0
          ? recurrenceDays
          : [getUTCDayOfWeek(startDateStr)];
      return days.includes(dayOfWeek);
    }

    case 'monthly': {
      const startDay = getUTCDayOfMonth(startDateStr);
      const lastDay = daysInMonth(getUTCYear(dateStr), getUTCMonth(dateStr));
      return getUTCDayOfMonth(dateStr) === Math.min(startDay, lastDay);
    }

    case 'yearly': {
      if (getUTCMonth(dateStr) !== getUTCMonth(startDateStr)) return false;
      const startDay = getUTCDayOfMonth(startDateStr);
      const lastDay = daysInMonth(getUTCYear(dateStr), getUTCMonth(dateStr));
      return getUTCDayOfMonth(dateStr) === Math.min(startDay, lastDay);
    }

    default: {
      if (recurrenceRule.startsWith('custom:')) {
        const interval = parseInt(recurrenceRule.split(':')[1], 10);
        if (!isNaN(interval) && interval > 0) {
          const diff = daysBetween(startDateStr, dateStr);
          return diff % interval === 0;
        }
      }
      if (recurrenceRule.startsWith('cycle:')) {
        const parts = recurrenceRule.split(':');
        const onDays = parseInt(parts[1], 10);
        const offDays = parseInt(parts[2], 10);
        if (!isNaN(onDays) && !isNaN(offDays) && onDays > 0 && offDays > 0) {
          const diff = daysBetween(startDateStr, dateStr);
          return diff % (onDays + offDays) < onDays;
        }
      }
      return false;
    }
  }
}

/**
 * First occurrence on or after `fromDateStr` for an event anchored at
 * `startDateStr`. Returns `startDateStr` for a non-recurring event, or `null`
 * when the recurrence has already ended (past `endDateStr`).
 *
 * Scans forward one day at a time (capped at ~2 years) using
 * `dateMatchesRecurrence`, so it never touches local-timezone date mutation.
 */
export function getNextOccurrence(
  startDateStr: string,
  recurrenceRule: string | null | undefined,
  fromDateStr: string,
  recurrenceDays?: number[] | null,
  endDateStr?: string | null,
): string | null {
  if (!recurrenceRule) {
    // Non-recurring event: its single scheduled date.
    return startDateStr;
  }

  let current = fromDateStr < startDateStr ? startDateStr : fromDateStr;
  const MAX_SCAN_DAYS = 366 * 2;

  for (let i = 0; i < MAX_SCAN_DAYS; i++) {
    if (endDateStr && current > endDateStr) return null;
    if (dateMatchesRecurrence(current, startDateStr, recurrenceRule, recurrenceDays, false)) {
      return current;
    }
    current = addDays(current, 1);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Schedule periods (1.4.6 H20): the occurrence rule S2, ported from
// `backend/src/utils/recurrence.ts` (`seriesOccursOn`). The backend fixture file
// `backend/scripts/fixtures/schedule-period-parity.json` is copied to
// `src/__tests__/fixtures/` and the port is pinned against it day by day.
// Same file on web (`webapp/src/utils/recurrence.ts`).
// ---------------------------------------------------------------------------

/** One closed schedule period of a series root (`recurrence_history[i]`), as read back. */
export interface SchedulePeriod {
  from: string;
  to: string;
  rule: string;
  days: number[] | null;
  anchor: string;
  end: string | null;
}

/** The root columns the rule reads. Absent `recurrence_anchor_date` / `recurrence_history` = NULL. */
export interface ScheduleSeriesRoot {
  id?: string | null;
  scheduled_date: string;
  recurrence_rule: string | null;
  recurrence_days?: number[] | null;
  recurrence_end_date?: string | null;
  recurrence_anchor_date?: string | null;
  /** What the API sends in place of the two history columns (never sent): the repeat's anchor day, present only on an anchored root. */
  schedule_anchor_date?: string | null;
  recurrence_history?: unknown;
}

const PERIOD_DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const PERIOD_RULE_RE = /^(daily|every_other_day|weekly|monthly|yearly|custom:[0-9]+|cycle:[0-9]+:[0-9]+)$/;

function periodDate(value: unknown, what: string): string {
  if (typeof value !== 'string' || !PERIOD_DATE_RE.test(value) || value.startsWith('0000')) {
    throw new Error(`${what} is not a date`);
  }
  const d = new Date(`${value}T12:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().split('T')[0] !== value) {
    throw new Error(`${what} is not a real date`);
  }
  return value;
}

/** Reads `recurrence_history` exactly as the server does, and throws where it raises. */
export function parseScheduleHistory(history: unknown): SchedulePeriod[] {
  if (!Array.isArray(history)) throw new Error('history is not an array');
  return history.map((entry: unknown, i: number) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`entry ${i} is not an object`);
    }
    const e = entry as Record<string, unknown>;
    const from = periodDate(e.from, `entry ${i} from`);
    const to = periodDate(e.to, `entry ${i} to`);
    const anchor = periodDate(e.anchor, `entry ${i} anchor`);
    const end = e.end === undefined || e.end === null ? null : periodDate(e.end, `entry ${i} end`);
    if (typeof e.rule !== 'string' || !PERIOD_RULE_RE.test(e.rule)) {
      throw new Error(`entry ${i} rule is not readable`);
    }
    const rule = e.rule;
    if (rule.startsWith('custom:') || rule.startsWith('cycle:')) {
      for (const part of rule.split(':').slice(1)) {
        const n = Number(part);
        if (!(n >= 1 && n <= 2147483647)) throw new Error(`entry ${i} rule interval out of range`);
      }
    }
    let days: number[] | null = null;
    if (e.days !== undefined && e.days !== null) {
      if (!Array.isArray(e.days)) throw new Error(`entry ${i} days is not an array`);
      days = e.days.map((d: unknown) => {
        if (typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6) {
          throw new Error(`entry ${i} days out of range`);
        }
        return d;
      });
    }
    return { from, to, rule, days, anchor, end };
  });
}

/** Mirror of SQL `is_recurrence_date(rule, days, start, check, end)` (a null rule matches nothing). */
export function isRecurrenceDate(
  rule: string | null,
  days: number[] | null | undefined,
  start: string,
  check: string,
  end: string | null | undefined,
): boolean {
  if (check < start) return false;
  if (end && check > end) return false;
  if (!rule) return false;
  return dateMatchesRecurrence(check, start, rule, days ?? undefined, false);
}

/** True when a schedule change ever touched this root (either column set). */
function hasSchedulePeriods(root: ScheduleSeriesRoot): boolean {
  return root.recurrence_anchor_date != null || root.schedule_anchor_date != null || root.recurrence_history != null;
}

/**
 * Does this series root have a dose on `dateStr`? History first; after the last period the row's rule measured
 * from `recurrence_anchor_date ?? scheduled_date`, with the row's end. Both columns NULL: exactly the old
 * `dateMatchesRecurrence` answer (the caller keeps its own end-date check). An unreadable history answers by the
 * current rule, as if there were none. Never throws.
 */
export function seriesOccursOn(
  root: ScheduleSeriesRoot,
  dateStr: string,
  opts: { ignoreEndDates?: boolean } = {},
): boolean {
  if (!hasSchedulePeriods(root)) {
    return dateMatchesRecurrence(
      dateStr,
      root.scheduled_date,
      root.recurrence_rule,
      root.recurrence_days ?? undefined,
      false,
    );
  }
  // A client never sees the history: days before `schedule_anchor_date` answer false here (never computed locally).
  const currentFrom = root.recurrence_anchor_date ?? root.schedule_anchor_date ?? root.scheduled_date;
  const rowEnd = opts.ignoreEndDates ? null : root.recurrence_end_date;
  try {
    if (dateStr < root.scheduled_date) return false;
    if (root.recurrence_history != null) {
      const periods = parseScheduleHistory(root.recurrence_history);
      const p = periods.find((x) => x.from <= dateStr && dateStr <= x.to);
      if (p) return isRecurrenceDate(p.rule, p.days, p.anchor, dateStr, opts.ignoreEndDates ? null : p.end);
    }
    return isRecurrenceDate(root.recurrence_rule, root.recurrence_days, currentFrom, dateStr, rowEnd);
  } catch {
    return isRecurrenceDate(root.recurrence_rule, root.recurrence_days, currentFrom, dateStr, rowEnd);
  }
}

/** The last day `seriesOccursOn` can answer true for, or null when there is no bound. */
export function seriesLastPossibleDate(root: ScheduleSeriesRoot): string | null {
  const rowEnd = root.recurrence_end_date ?? null;
  if (!hasSchedulePeriods(root) || rowEnd === null) return rowEnd;
  if (root.recurrence_history == null) return rowEnd;
  try {
    const periods = parseScheduleHistory(root.recurrence_history);
    const lastTo = periods.length > 0 ? periods[periods.length - 1].to : null;
    return lastTo !== null && lastTo > rowEnd ? lastTo : rowEnd;
  } catch {
    return rowEnd;
  }
}
