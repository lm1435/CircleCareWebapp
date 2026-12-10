import type { CalendarEvent, CreateEventRequest } from '@/api/calendarEvents';

/**
 * 1.4.6 H20: the REPEAT and END DATE of a medication are saved by ONE schedule request
 * (`POST /circles/:c/medications/:id/schedule`), "All" (`scope: 'link'`) or "Only" (`scope: 'only'`), never by a
 * PATCH per time. Same file on web (`webapp/src/utils/medicationScheduleChange.ts`).
 *
 * SAVE ORDER (docs/prep-146/medication-history-build.md S8), a fixed order of idempotent steps, not a transaction:
 *   reactivate -> discontinue -> add times -> schedule -> name / dose / details (the opened time's PATCH, "All"'s
 *   patches, photos). A failed step stops the order; Retry resumes at that step and never repeats an earlier one.
 *
 * The sheet before the question shows what the server WOULD do (`dry_run`): the first day per time comes from the
 * server's answer (`first_day`), never from client date arithmetic.
 */

/** The server's scope words: "All" = `link`, "Only" = `only`. */
export type ScheduleScope = 'link' | 'only';

export interface ScheduleRequestBody {
  scope: ScheduleScope;
  recurrence_rule: string;
  /** Always sent with the rule: the chosen weekdays for `weekly`, null otherwise. */
  recurrence_days: number[] | null;
  /** Only when the end date changed (omitted = every time keeps its own end). */
  recurrence_end_date?: string | null;
  /** The live linked roots the screen believes it is changing; a mismatch is `LINK_CHANGED`. */
  expected_root_ids?: string[];
  dry_run?: boolean;
}

export interface ScheduleAnswer {
  anchor_date: string;
  /** Roots whose schedule changes (`first_day` has one entry per changed root). */
  changed: string[];
  unchanged: string[];
  /** Root id -> the first day the new schedule gives a dose (null = none within the horizon). */
  first_day: Record<string, string | null>;
  removed_doses: { root_id: string; event_id: string; date: string }[];
  dry_run?: boolean;
}

export interface ScheduleChange {
  rule: string;
  days: number[] | null;
  endDate: string | null;
  /** The end date is part of this change (it goes in the request). */
  hasEnd: boolean;
  repeatChanged: boolean;
  endChanged: boolean;
}

const textOf = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const daysKey = (v: unknown): string =>
  Array.isArray(v) ? [...v].map(Number).sort((a, b) => a - b).join(',') : '';

/**
 * Does this save change the repeat or the end date of a recurring medication? `stored` is the opened time's SERIES
 * ROOT as stored; `data` the form's save. `null` = no schedule request is needed (nothing changed), or the
 * medication cannot use one: a one-off (the server answers NOT_RECURRING) or a repeat being turned off (a rule is
 * required). Those keep the ordinary PATCH. An ABSENT key never counts as a change.
 */
export function scheduleChangeOf(
  stored: CalendarEvent,
  data: Partial<CreateEventRequest>,
  /**
   * `endToday` (the recipient's today) is given ONLY where the medication has other linked times (the question is
   * asked): there "Repeat: Once" on a STARTED time is an end-of-repeat change from today (see `endRepeatChangeOf`).
   * A single-time medication and a not-yet-started one never pass it and keep the ordinary PATCH.
   */
  opts: { endToday?: string } = {}
): ScheduleChange | null {
  if (stored.event_type !== 'medication' || stored.as_needed) return null;
  if (opts.endToday && data.recurrence_rule === null) return endRepeatChangeOf(stored, opts.endToday);
  const rule = typeof data.recurrence_rule === 'string' ? data.recurrence_rule : null;
  if (!stored.recurrence_rule || !rule) return null;
  const days = rule === 'weekly' && Array.isArray(data.recurrence_days) && data.recurrence_days.length > 0
    ? [...data.recurrence_days]
    : null;
  const repeatChanged =
    rule !== stored.recurrence_rule ||
    (rule === 'weekly' && daysKey(days) !== daysKey(stored.recurrence_days));
  const hasEndKey = 'recurrence_end_date' in data && data.recurrence_end_date !== undefined;
  const endDate = hasEndKey ? textOf(data.recurrence_end_date).slice(0, 10) || null : null;
  const endChanged = hasEndKey && (endDate ?? '') !== textOf(stored.recurrence_end_date).slice(0, 10);
  if (!repeatChanged && !endChanged) return null;
  return { rule, days, endDate, hasEnd: endChanged, repeatChanged, endChanged };
}

const dayBefore = (day: string): string => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

/**
 * "Repeat: Once" (rule -> null) on a STARTED, recurring medication with linked times: the schedule request cannot
 * clear a rule, so it ENDS the repeat from today exactly as the server does for a single time (`endRepeatFromToday`):
 * the rule and days as stored, the end date = yesterday. Past days stay as they were. `null` = the ordinary path
 * (not started, not recurring, or already ended before today).
 */
export function endRepeatChangeOf(stored: CalendarEvent, today: string): ScheduleChange | null {
  if (!stored.recurrence_rule) return null;
  const start = textOf(stored.scheduled_date).slice(0, 10);
  if (!start || start >= today) return null;
  const storedEnd = textOf(stored.recurrence_end_date).slice(0, 10);
  if (storedEnd && storedEnd < today) return null;
  const endDate = dayBefore(today);
  const days =
    stored.recurrence_rule === 'weekly' && Array.isArray(stored.recurrence_days) && stored.recurrence_days.length > 0
      ? [...stored.recurrence_days]
      : null;
  return { rule: stored.recurrence_rule, days, endDate, hasEnd: true, repeatChanged: false, endChanged: true };
}

/**
 * BUG 4 (owner decision, build 11): editing a ONE-TIME medication whose first day is before the recipient's today and
 * making it repeat starts the series on that old day (Start is locked), so every day since without a record shows as
 * "not marked". Saving is unchanged; the screen WARNS first. Returns the whole days since the first day, or `null`
 * when no warning applies (a task or appointment, as-needed, a child row, an already-repeating medication, a repeat
 * turned off or unchanged, a first day of today or later).
 */
export function pastOneOffRepeatDaysSince(
  stored: Pick<CalendarEvent, 'event_type' | 'as_needed' | 'parent_event_id' | 'recurrence_rule' | 'scheduled_date'>,
  data: Partial<CreateEventRequest>,
  today: string
): number | null {
  if (stored.event_type !== 'medication' || stored.as_needed || data.as_needed) return null;
  if (stored.parent_event_id || stored.recurrence_rule) return null;
  if (data.event_type !== undefined && data.event_type !== 'medication') return null;
  if (typeof data.recurrence_rule !== 'string' || !data.recurrence_rule) return null;
  const first = textOf(stored.scheduled_date).slice(0, 10);
  if (!first || !today || first >= today) return null;
  const ms = Date.parse(`${today}T12:00:00Z`) - Date.parse(`${first}T12:00:00Z`);
  return Math.max(1, Math.round(ms / 86_400_000));
}

/** The analytics bucket of "days since the first dose" (never the day itself). */
export function daysSinceBucket(days: number): '1' | '2_7' | '8_30' | '31_plus' {
  if (days <= 1) return '1';
  if (days <= 7) return '2_7';
  return days <= 30 ? '8_30' : '31_plus';
}

/**
 * `endToday` for `scheduleChangeOf`, only when the OPENED row is a ROOT that has a repeat. A child or virtual row
 * stores no rule of its own, and its form saves `recurrence_rule: null` without the person choosing Once, so that
 * null must never read as "end the repeat".
 */
export function endTodayFor(
  opened: Pick<CalendarEvent, 'parent_event_id' | 'recurrence_rule'> | null | undefined,
  today: string | undefined
): string | undefined {
  return opened && !opened.parent_event_id && opened.recurrence_rule ? today : undefined;
}

/** The form's save without the three fields the schedule request owns (no PATCH ever carries them again). */
export function withoutScheduleFields<T extends Partial<CreateEventRequest>>(data: T): T {
  const copy = { ...data } as Record<string, unknown>;
  delete copy.recurrence_rule;
  delete copy.recurrence_days;
  delete copy.recurrence_end_date;
  return copy as T;
}

/** The ids the request names: unique, lowercase, sorted (the server compares them as a set). */
export function expectedRootIds(rootIds: readonly string[]): string[] {
  return Array.from(new Set(rootIds.map((id) => id.toLowerCase()))).sort();
}

export function scheduleRequestBody(
  change: ScheduleChange,
  scope: ScheduleScope,
  rootIds: readonly string[],
  dryRun = false
): ScheduleRequestBody {
  return {
    scope,
    recurrence_rule: change.rule,
    recurrence_days: change.rule === 'weekly' ? change.days : null,
    ...(change.hasEnd ? { recurrence_end_date: change.endDate } : {}),
    expected_root_ids: expectedRootIds(rootIds),
    ...(dryRun ? { dry_run: true } : {}),
  };
}

export type ScheduleRuleKind =
  | 'daily'
  | 'every_other_day'
  | 'weekly'
  | 'monthly'
  | 'yearly'
  | 'custom'
  | 'cycle';

/** The analytics enum of a rule (never the interval or the days). */
export function ruleKindOf(rule: string): ScheduleRuleKind {
  if (rule.startsWith('custom:')) return 'custom';
  if (rule.startsWith('cycle:')) return 'cycle';
  switch (rule) {
    case 'every_other_day':
    case 'weekly':
    case 'monthly':
    case 'yearly':
      return rule;
    default:
      return 'daily';
  }
}

/** What went wrong with a schedule request, from the server's error code. */
export type ScheduleFailure =
  /** The times of the medication changed meanwhile: redraw the sheet from fresh data, save nothing. */
  | 'link_changed'
  /** The repeat can no longer be changed this way (not recurring, refused repeat): not retryable. */
  | 'not_recurring'
  | 'invalid'
  /** The server's switch is off (503 SCHEDULE_CHANGES_OFF), or busy (retryable 503), or any other failure. */
  | 'retry';

export function scheduleFailureOf(err: unknown): ScheduleFailure {
  const code = (err as { error?: { code?: unknown } } | null)?.error?.code;
  switch (code) {
    case 'LINK_CHANGED':
      return 'link_changed';
    case 'NOT_RECURRING':
      return 'not_recurring';
    case 'INVALID_RECURRENCE':
      return 'invalid';
    default:
      return 'retry';
  }
}

/** The analytics event: enums, counts and booleans only. */
export interface ScheduleChangedEvent {
  scope: 'all' | 'only';
  ruleKind: ScheduleRuleKind;
  timesChanged: number;
  timesAdded: number;
  hasEndDate: boolean;
}

export function scheduleChangedEvent(input: {
  scope: ScheduleScope;
  change: ScheduleChange;
  answer: Pick<ScheduleAnswer, 'changed'> | null;
  timesAdded: number;
}): ScheduleChangedEvent {
  return {
    scope: input.scope === 'link' ? 'all' : 'only',
    ruleKind: ruleKindOf(input.change.rule),
    timesChanged: input.answer ? input.answer.changed.length : 0,
    timesAdded: input.timesAdded,
    hasEndDate: !!input.change.endDate,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// THE SHEET'S "STARTS" LINES, from the server's answer
// ─────────────────────────────────────────────────────────────────────────────

export type FirstDayWhen = 'today' | 'tomorrow' | 'date' | 'none';

export interface FirstDayGroup {
  when: FirstDayWhen;
  /** The server's first day (`YYYY-MM-DD`), null for `none`. */
  date: string | null;
  /** The clocks of the times that start on that day, in clock order (as the caller labels them). */
  clocks: string[];
}

const nextDay = (day: string): string => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().split('T')[0];
};

/**
 * Times grouped by the first day the SERVER says they start ("6:00 from tomorrow; 18:00 and 21:00 from today").
 * `first_day` is read as it comes: this only decides the words ("today", "tomorrow", a date) by comparing the
 * server's day with the recipient's `today`. Times the server leaves out (`unchanged`) and times the customer is
 * discontinuing (`skip`) are not listed. Groups are ordered by their earliest clock.
 */
export function firstDayGroups(
  answer: Pick<ScheduleAnswer, 'first_day'>,
  times: readonly { rootId: string; clock: string | null }[],
  today: string,
  skip: ReadonlySet<string> = new Set()
): FirstDayGroup[] {
  const tomorrow = nextDay(today);
  const groups = new Map<string, FirstDayGroup>();
  const ordered = times
    .filter((x) => !skip.has(x.rootId) && Object.prototype.hasOwnProperty.call(answer.first_day, x.rootId))
    .sort((a, b) => ((a.clock ?? '99:99') < (b.clock ?? '99:99') ? -1 : 1));
  for (const x of ordered) {
    const day = answer.first_day[x.rootId] ?? null;
    const key = day ?? 'none';
    let group = groups.get(key);
    if (!group) {
      const when: FirstDayWhen =
        day === null ? 'none' : day <= today ? 'today' : day === tomorrow ? 'tomorrow' : 'date';
      group = { when, date: day, clocks: [] };
      groups.set(key, group);
    }
    group.clocks.push(x.clock ?? '');
  }
  return [...groups.values()];
}

/** "a", "a and b", "a, b and c" with the caller's word for "and". */
export function joinTimes(items: readonly string[], and: string): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} ${and} ${items[items.length - 1]}`;
}

/** `true` once the medication's start day has passed: its first day cannot be moved any more (owner decision 2). */
export function startDayLocked(scheduledDate: string | null | undefined, today: string): boolean {
  return !!scheduledDate && scheduledDate.slice(0, 10) < today;
}
