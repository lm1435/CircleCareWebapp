import { describe, expect, it } from 'vitest';
import type { CalendarEvent } from '@/api/calendarEvents';
import {
  daysSinceBucket,
  endTodayFor,
  expectedRootIds,
  pastOneOffRepeatDaysSince,
  firstDayGroups,
  joinTimes,
  ruleKindOf,
  scheduleChangeOf,
  scheduleChangedEvent,
  scheduleFailureOf,
  scheduleRequestBody,
  startDayLocked,
  withoutScheduleFields,
} from '../medicationScheduleChange';

/** 1.4.6 H20: the schedule request's pure rules. Same cases on web. */
const stored = (over: Partial<CalendarEvent> = {}): CalendarEvent =>
  ({
    id: 'main',
    event_type: 'medication',
    scheduled_date: '2026-12-01',
    recurrence_rule: 'daily',
    recurrence_days: null,
    recurrence_end_date: null,
    ...over,
  }) as CalendarEvent;

describe('scheduleChangeOf', () => {
  it('P: a new rule, new weekdays or a new end date is a schedule change', () => {
    expect(scheduleChangeOf(stored(), { recurrence_rule: 'every_other_day' })).toMatchObject({
      rule: 'every_other_day',
      repeatChanged: true,
      endChanged: false,
      hasEnd: false,
    });
    expect(
      scheduleChangeOf(stored({ recurrence_rule: 'weekly', recurrence_days: [1, 3] }), {
        recurrence_rule: 'weekly',
        recurrence_days: [1, 3, 5],
      })
    ).toMatchObject({ days: [1, 3, 5], repeatChanged: true });
    expect(scheduleChangeOf(stored(), { recurrence_rule: 'daily', recurrence_end_date: '2027-03-31' })).toMatchObject({
      endChanged: true,
      hasEnd: true,
      endDate: '2027-03-31',
      repeatChanged: false,
    });
  });
  it('N: unchanged, an absent key, a re-ordered weekday list, a one-off or a cleared repeat is none', () => {
    expect(scheduleChangeOf(stored(), { recurrence_rule: 'daily', recurrence_end_date: null })).toBeNull();
    expect(scheduleChangeOf(stored(), {})).toBeNull();
    expect(
      scheduleChangeOf(stored({ recurrence_rule: 'weekly', recurrence_days: [1, 3] }), {
        recurrence_rule: 'weekly',
        recurrence_days: [3, 1],
      })
    ).toBeNull();
    // A one-off cannot use the endpoint (NOT_RECURRING); turning a repeat off needs a rule it does not have.
    expect(scheduleChangeOf(stored({ recurrence_rule: null }), { recurrence_rule: 'daily' })).toBeNull();
    expect(scheduleChangeOf(stored(), { recurrence_rule: undefined })).toBeNull();
    expect(scheduleChangeOf(stored({ as_needed: true }), { recurrence_rule: 'weekly' })).toBeNull();
    expect(scheduleChangeOf(stored({ event_type: 'appointment' }), { recurrence_rule: 'weekly' })).toBeNull();
  });
  it('N: days are only read for weekly', () => {
    expect(scheduleChangeOf(stored(), { recurrence_rule: 'every_other_day', recurrence_days: [1] })?.days).toBeNull();
  });
});

describe('the request body', () => {
  const change = scheduleChangeOf(stored(), { recurrence_rule: 'weekly', recurrence_days: [1, 3], recurrence_end_date: '2027-03-31' })!;
  it('P: one body carries scope, rule, days, end and the sorted unique lowercase ids', () => {
    expect(scheduleRequestBody(change, 'link', ['B', 'a', 'b'])).toEqual({
      scope: 'link',
      recurrence_rule: 'weekly',
      recurrence_days: [1, 3],
      recurrence_end_date: '2027-03-31',
      expected_root_ids: ['a', 'b'],
    });
    expect(scheduleRequestBody(change, 'only', ['main'], true).dry_run).toBe(true);
    expect(expectedRootIds(['b', 'a', 'A'])).toEqual(['a', 'b']);
  });
  it('N: the end date key is left out when the end date did not change, and days are null off weekly', () => {
    const repeatOnly = scheduleChangeOf(stored(), { recurrence_rule: 'monthly' })!;
    const body = scheduleRequestBody(repeatOnly, 'link', ['main']);
    expect('recurrence_end_date' in body).toBe(false);
    expect(body.recurrence_days).toBeNull();
    expect('dry_run' in body).toBe(false);
  });
  it('N: no PATCH body keeps the repeat, days or end date', () => {
    const cleaned = withoutScheduleFields({ title: 'A', recurrence_rule: 'daily', recurrence_days: [1], recurrence_end_date: '2027-01-01', medication_dosage: '5 mg' });
    expect(cleaned).toEqual({ title: 'A', medication_dosage: '5 mg' });
    expect('recurrence_rule' in cleaned).toBe(false);
  });
});

describe('failures, analytics, words', () => {
  it('P: the server codes map to the four outcomes', () => {
    expect(scheduleFailureOf({ error: { code: 'LINK_CHANGED' } })).toBe('link_changed');
    expect(scheduleFailureOf({ error: { code: 'NOT_RECURRING' } })).toBe('not_recurring');
    expect(scheduleFailureOf({ error: { code: 'INVALID_RECURRENCE' } })).toBe('invalid');
    expect(scheduleFailureOf({ error: { code: 'SCHEDULE_CHANGES_OFF' } })).toBe('retry');
    expect(scheduleFailureOf({ error: { code: 'SERVICE_UNAVAILABLE' } })).toBe('retry');
    expect(scheduleFailureOf(new Error('network'))).toBe('retry');
    expect(scheduleFailureOf(null)).toBe('retry');
  });
  it('P: the event is enums, counts and a boolean only', () => {
    const change = scheduleChangeOf(stored(), { recurrence_rule: 'cycle:5:2', recurrence_end_date: '2027-03-31' })!;
    const event = scheduleChangedEvent({
      scope: 'link',
      change,
      answer: { changed: ['a', 'b'] },
      timesAdded: 1,
    });
    expect(event).toEqual({ scope: 'all', ruleKind: 'cycle', timesChanged: 2, timesAdded: 1, hasEndDate: true });
    expect(JSON.stringify(event)).not.toMatch(/2027|cycle:5|main/);
    expect(scheduleChangedEvent({ scope: 'only', change, answer: null, timesAdded: 0 })).toMatchObject({ scope: 'only', timesChanged: 0 });
  });
  it('P: rule kinds are an enum', () => {
    expect(['daily', 'every_other_day', 'weekly', 'monthly', 'yearly', 'custom:3', 'cycle:2:2'].map(ruleKindOf)).toEqual([
      'daily', 'every_other_day', 'weekly', 'monthly', 'yearly', 'custom', 'cycle',
    ]);
  });
  it('P: "6:00 from tomorrow; 18:00 and 21:00 from today" comes from the server days only', () => {
    const groups = firstDayGroups(
      { first_day: { a: '2026-12-04', b: '2026-12-03', c: '2026-12-03', d: null } },
      [
        { rootId: 'c', clock: '21:00' },
        { rootId: 'a', clock: '06:00' },
        { rootId: 'b', clock: '18:00' },
        { rootId: 'd', clock: '23:00' },
      ],
      '2026-12-03'
    );
    expect(groups.map((g) => [g.when, g.clocks])).toEqual([
      ['tomorrow', ['06:00']],
      ['today', ['18:00', '21:00']],
      ['none', ['23:00']],
    ]);
    expect(joinTimes(['6', '18', '21'], 'and')).toBe('6, 18 and 21');
    expect(joinTimes(['6', '18'], 'and')).toBe('6 and 18');
  });
  it('N: a time being discontinued, or one the server did not change, is not listed; a later day is a date', () => {
    const groups = firstDayGroups(
      { first_day: { a: '2026-12-09', b: '2026-12-03' } },
      [
        { rootId: 'a', clock: '06:00' },
        { rootId: 'b', clock: '18:00' },
        { rootId: 'c', clock: '12:00' },
      ],
      '2026-12-03',
      new Set(['b'])
    );
    expect(groups).toEqual([{ when: 'date', date: '2026-12-09', clocks: ['06:00'] }]);
  });
  it('P/N: the start day is locked only once its first day has passed', () => {
    expect(startDayLocked('2026-12-02', '2026-12-03')).toBe(true);
    expect(startDayLocked('2026-12-03', '2026-12-03')).toBe(false);
    expect(startDayLocked('2026-12-20', '2026-12-03')).toBe(false);
    expect(startDayLocked(null, '2026-12-03')).toBe(false);
  });
});

describe('pastOneOffRepeatDaysSince (BUG 4 warning)', () => {
  const stored = (over: Record<string, unknown> = {}) =>
    ({ event_type: 'medication', scheduled_date: '2026-12-01', recurrence_rule: null, parent_event_id: null, as_needed: false, ...over }) as unknown as CalendarEvent;
  const TODAY = '2026-12-08';
  it('P: a one-time medication with a past first day made to repeat = whole days since', () => {
    expect(pastOneOffRepeatDaysSince(stored(), { recurrence_rule: 'daily' }, TODAY)).toBe(7);
    expect(pastOneOffRepeatDaysSince(stored({ scheduled_date: '2026-12-07' }), { recurrence_rule: 'weekly' }, TODAY)).toBe(1);
  });
  it.each([
    ['a first day of today', stored({ scheduled_date: TODAY }), { recurrence_rule: 'daily' }],
    ['a first day in the future', stored({ scheduled_date: '2026-12-09' }), { recurrence_rule: 'daily' }],
    ['an already-repeating medication', stored({ recurrence_rule: 'weekly' }), { recurrence_rule: 'daily' }],
    ['a repeat turned to Never', stored(), { recurrence_rule: null }],
    ['an unchanged one-time rule (key absent)', stored(), {}],
    ['a child row', stored({ parent_event_id: 'root' }), { recurrence_rule: 'daily' }],
    ['an appointment', stored({ event_type: 'appointment' }), { recurrence_rule: 'daily' }],
    ['a task', stored({ event_type: 'task' }), { recurrence_rule: 'daily' }],
    ['an as-needed medication', stored({ as_needed: true }), { recurrence_rule: 'daily' }],
  ])('N: no warning for %s', (_n, row, data) => {
    expect(pastOneOffRepeatDaysSince(row, data as never, TODAY)).toBeNull();
  });
  it('buckets the days (never the day itself)', () => {
    expect([1, 2, 7, 8, 30, 31, 400].map(daysSinceBucket)).toEqual(['1', '2_7', '2_7', '8_30', '8_30', '31_plus', '31_plus']);
  });
});

describe('endTodayFor (BUG 7 guard: a child row with a null rule is not "Once")', () => {
  it('P: a root that has a repeat passes today through', () => {
    expect(endTodayFor({ parent_event_id: null, recurrence_rule: 'daily' }, '2026-12-08')).toBe('2026-12-08');
  });
  it.each([
    ['a physical child row (rule null, parent set)', { parent_event_id: 'root', recurrence_rule: null }],
    ['a virtual occurrence', { parent_event_id: 'root', recurrence_rule: 'daily' }],
    ['a one-time root (no rule)', { parent_event_id: null, recurrence_rule: null }],
  ])('N: %s never ends a repeat', (_n, row) => {
    expect(endTodayFor(row, '2026-12-08')).toBeUndefined();
  });
});
