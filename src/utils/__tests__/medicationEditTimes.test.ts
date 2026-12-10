import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CalendarEvent } from '@/api/calendarEvents';
import {
  MAX_DOSE_TIMES,
  NO_PENDING_TIMES,
  addTime,
  clockInUse,
  editTimesFacts,
  hasPendingTimes,
  newTimePayload,
  newTimeStartDate,
  scheduleAnchorFor,
  planTimes,
  reactivatedEndDate,
  timeAlreadySaved,
  timesAfter,
  timesFull,
} from '@/utils/medicationEditTimes';

/**
 * EDIT MEDICATION, WHAT TIME? (1.4.6, owner approval 12-05, V2). Same cases on mobile
 * (mobile/src/__tests__/utils/medicationEditTimes.test.ts). P = positive, N = negative.
 */
const TODAY = '2026-12-05';
const row = (id: string, over: Partial<CalendarEvent> = {}): CalendarEvent =>
  ({
    id,
    circle_id: 'c',
    event_type: 'medication',
    title: 'Metformin',
    medication_name: 'Metformin',
    medication_dosage: '500 mg',
    scheduled_date: '2026-12-01',
    scheduled_time: '08:00:00',
    recurrence_rule: 'daily',
    notifications_enabled: true,
    reminder_at_due: true,
    ...over,
  }) as CalendarEvent;
const main = row('main');
const noon = row('noon', { scheduled_time: '12:00:00', refill_group_id: 'main', medication_dosage: '250 mg' });
const evening = row('evening', { scheduled_time: '18:00:00', refill_group_id: 'main' });
const stoppedNine = row('nine', { scheduled_time: '21:00:00', refill_group_id: 'main', discontinued_at: '2026-11-30T00:00:00Z' });
const roster = [main, noon, evening, stoppedNine];

describe('editTimesFacts', () => {
  it('P: the opened time, the other ACTIVE linked times (any dose) in clock order, the stopped ones, the main row', () => {
    const facts = editTimesFacts(roster, evening, TODAY)!;
    expect(facts.ownRootId).toBe('evening');
    expect(facts.groupId).toBe('main');
    expect(facts.others.map((o) => [o.rootId, o.clock, o.dose, o.isMain])).toEqual([
      ['main', '08:00', '500 mg', true],
      ['noon', '12:00', '250 mg', false],
    ]);
    expect(facts.stopped.map((o) => o.clock)).toEqual(['21:00']);
  });
  it('N: unknown roster, as-needed, or a stopped opened time -> null (the form never guesses)', () => {
    expect(editTimesFacts(null, main, TODAY)).toBeNull();
    expect(editTimesFacts([{ ...main, as_needed: true }], { ...main, as_needed: true }, TODAY)).toBeNull();
    expect(editTimesFacts(roster, stoppedNine, TODAY)).toBeNull();
  });
  it('N: a same-name twin saved separately (not linked) is not one of the times', () => {
    const twin = row('twin', { scheduled_time: '13:00:00' });
    const facts = editTimesFacts([main, twin], main, TODAY)!;
    expect(facts.others).toEqual([]);
  });
});

describe('pending changes: cap, duplicates, undo', () => {
  const facts = editTimesFacts(roster, evening, TODAY)!;
  it('P: Add a time adds a free clock, sorted, and counts toward the times after Save', () => {
    const r = addTime(facts, NO_PENDING_TIMES, '18:00', '15:30');
    expect(r).toEqual({ kind: 'added', pending: { discontinue: [], adds: ['15:30'] } });
    expect(timesAfter(facts, (r as { pending: typeof NO_PENDING_TIMES }).pending)).toBe(4);
  });
  it('N: the cap: 4 times is the most; a 5th is refused', () => {
    const p = { discontinue: [], adds: ['15:30'] };
    expect(timesFull(facts, p)).toBe(true);
    expect(addTime(facts, p, '18:00', '20:00')).toEqual({ kind: 'full' });
    expect(MAX_DOSE_TIMES).toBe(4);
  });
  it('P: a pending Discontinue frees a place under the cap', () => {
    const p = { discontinue: ['noon'], adds: ['15:30'] };
    expect(timesFull(facts, p)).toBe(false);
    expect(addTime(facts, p, '18:00', '20:00').kind).toBe('added');
  });
  it('N: a time already in the list (the opened one, another, a pending add) is refused', () => {
    expect(addTime(facts, NO_PENDING_TIMES, '18:00', '18:00')).toEqual({ kind: 'duplicate' });
    expect(addTime(facts, NO_PENDING_TIMES, '18:00', '08:00')).toEqual({ kind: 'duplicate' });
    expect(addTime(facts, { discontinue: [], adds: ['15:30'] }, '18:00', '15:30')).toEqual({ kind: 'duplicate' });
    expect(clockInUse(facts, NO_PENDING_TIMES, '18:00', '12:00')).toBe(true);
  });
  it('P: adding back a time pending Discontinue just undoes it; its clock is free for Change time', () => {
    const p = { discontinue: ['noon'], adds: [] };
    expect(addTime(facts, p, '18:00', '12:00')).toEqual({ kind: 'undone', pending: NO_PENDING_TIMES });
    expect(clockInUse(facts, p, '18:00', '12:00', { ignoreOwn: true })).toBe(false);
  });
  it('N: no pending change -> nothing to send', () => {
    expect(hasPendingTimes(NO_PENDING_TIMES)).toBe(false);
  });
});

describe('planTimes: what Save sends', () => {
  const facts = editTimesFacts(roster, evening, TODAY)!;
  it('P: a discontinued time added back is REACTIVATED (its history kept), a new clock is created', () => {
    const plan = planTimes(facts, { discontinue: ['noon'], adds: ['15:30', '21:00'] })!;
    expect(plan.discontinue.map((o) => o.rootId)).toEqual(['noon']);
    expect(plan.reactivate.map((o) => o.rootId)).toEqual(['nine']);
    expect(plan.create).toEqual(['15:30']);
    expect([plan.timesBefore, plan.timesAfter]).toEqual([3, 4]);
  });
  it('N: the opened time is never in the discontinue plan, even if its id is pending', () => {
    const plan = planTimes(facts, { discontinue: ['evening'], adds: [] })!;
    expect(plan.discontinue).toEqual([]);
  });
  it('N: a time that is live now is not sent again; past the cap nothing is planned', () => {
    expect(planTimes(facts, { discontinue: [], adds: ['12:00'] })!.create).toEqual([]);
    expect(planTimes(facts, { discontinue: [], adds: ['15:30', '16:30'] })).toBeNull();
    expect(planTimes(facts, { discontinue: [], adds: ['15:30'] })!.timesAfter).toBe(4);
  });
});

describe('newTimePayload', () => {
  const base = {
    title: 'Metformin',
    medication_name: 'Metformin',
    medication_dosage: '750 mg',
    recurrence_rule: 'daily',
    recurrence_end_date: null,
    description: '',
    pharmacy_name: 'Main St',
    notifications_enabled: true,
    reminder_at_due: true,
  };
  it('P: points at the MAIN row, holds no pill count of its own, takes the form dose and clock', () => {
    const body = newTimePayload(base, '15:30', TODAY, 'main') as unknown as Record<string, unknown>;
    expect(body).toMatchObject({
      event_type: 'medication',
      scheduled_date: TODAY,
      scheduled_time: '15:30',
      refill_group_id: 'main',
      track_refills: false,
      medication_dosage: '750 mg',
      pharmacy_name: 'Main St',
    });
    for (const k of ['quantity_remaining', 'quantity_per_refill', 'pills_per_day', 'id']) expect(body).not.toHaveProperty(k);
  });
  it('N: a create never sends null or a blank detail; no main row id -> refuses to build one', () => {
    const body = newTimePayload(base, '15:30', TODAY, 'main') as unknown as Record<string, unknown>;
    expect(body).not.toHaveProperty('recurrence_end_date');
    expect(body).not.toHaveProperty('description');
    expect(() => newTimePayload(base, '15:30', TODAY, '')).toThrow();
  });
});

describe('timeAlreadySaved (the duplicate check before a retry)', () => {
  it('P: a first try that landed (active row of this link at that clock) is found', () => {
    const landed = row('landed', { scheduled_time: '15:30:00', refill_group_id: 'main' });
    expect(timeAlreadySaved([...roster, landed], 'main', '15:30')).toBe(true);
  });
  it('N: another link, a stopped row, or an unknown roster do not count', () => {
    const other = row('other', { scheduled_time: '15:30:00' });
    expect(timeAlreadySaved([...roster, other], 'main', '15:30')).toBe(false);
    expect(timeAlreadySaved(roster, 'main', '21:00')).toBe(false);
    expect(timeAlreadySaved(null, 'main', '15:30')).toBe(false);
  });
});

describe('newTimeStartDate', () => {
  it('P: daily starts today; a later series start is kept', () => {
    expect(newTimeStartDate({ startDate: '2026-12-01', rule: 'daily', today: TODAY })).toBe(TODAY);
    expect(newTimeStartDate({ startDate: '2026-12-20', rule: 'daily', today: TODAY })).toBe('2026-12-20');
  });
  it('P: some days start on the next dose day; a cycle keeps its on/off step', () => {
    // 2026-12-05 is a Saturday (6); Mondays (1) -> 2026-12-07.
    expect(newTimeStartDate({ startDate: '2026-11-02', rule: 'weekly', days: [1], today: TODAY })).toBe('2026-12-07');
    // cycle 21 on / 7 off from 2026-11-01: today is day 6 of a cycle; a new time starts with the next one (12-27).
    expect(newTimeStartDate({ startDate: '2026-11-01', rule: 'cycle:21:7', today: TODAY })).toBe('2026-12-27');
  });
  it('N: never before today (no past "not marked" doses)', () => {
    expect(newTimeStartDate({ startDate: '2026-01-01', rule: null, today: TODAY })).toBe(TODAY);
    expect(newTimeStartDate({ startDate: '2026-11-01', rule: 'every_other_day', today: TODAY }) >= TODAY).toBe(true);
  });
});

describe('reactivatedEndDate (add back a time whose end has passed)', () => {
  it('P: a passed end takes the opened time\'s end, or none', () => {
    expect(reactivatedEndDate({ endDate: '2026-11-30' }, '2027-03-31', TODAY)).toBe('2027-03-31');
    expect(reactivatedEndDate({ endDate: '2026-11-30' }, null, TODAY)).toBeNull();
    expect(reactivatedEndDate({ endDate: '2026-11-30' }, '2026-12-01', TODAY), 'an opened end that also passed -> none').toBeNull();
  });
  it('N: a future end, an end of today, or no end is left alone', () => {
    expect(reactivatedEndDate({ endDate: '2027-01-31' }, null, TODAY)).toBeUndefined();
    expect(reactivatedEndDate({ endDate: TODAY }, null, TODAY)).toBeUndefined();
    expect(reactivatedEndDate({ endDate: '' }, '2027-03-31', TODAY)).toBeUndefined();
  });
  it('N: the row carries its own end from the roster (never the opened time\'s)', () => {
    const ended = row('ended', { scheduled_time: '21:00:00', refill_group_id: 'main', discontinued_at: '2026-11-01T00:00:00Z', recurrence_end_date: '2026-11-01' });
    expect(editTimesFacts([main, ended], main, TODAY)!.stopped[0].endDate).toBe('2026-11-01');
  });
});

describe('newTimeStartDate: 1.4.6 H20 schedule_anchor_date', () => {
  it('P anchored cycle measures from the anchor (2026-11-15 + 28 = 2026-12-13), not the old start (-> 12-27)', () => {
    expect(
      newTimeStartDate({ startDate: '2026-11-01', anchorDate: '2026-11-15', rule: 'cycle:21:7', today: TODAY })
    ).toBe('2026-12-13');
  });
  it('N no anchor (or null): exactly as before', () => {
    expect(newTimeStartDate({ startDate: '2026-11-01', rule: 'cycle:21:7', today: TODAY })).toBe('2026-12-27');
    expect(newTimeStartDate({ startDate: '2026-11-01', anchorDate: null, rule: 'cycle:21:7', today: TODAY })).toBe('2026-12-27');
  });
  it('P anchored every-other-day follows the anchor parity', () => {
    // anchor 12-04: doses 12-04, 12-06 -> from today 12-05 the next is 12-06.
    expect(newTimeStartDate({ startDate: '2026-12-01', anchorDate: '2026-12-04', rule: 'custom:2', today: TODAY })).toBe('2026-12-06');
  });
});

describe('scheduleAnchorFor and its wiring in AddEventModal', () => {
  const src = readFileSync(resolve(__dirname, '../../components/calendar/AddEventModal.tsx'), 'utf8');

  it('P: an anchored root gives its anchor', () => {
    expect(scheduleAnchorFor({ schedule_anchor_date: '2026-12-04' })).toBe('2026-12-04');
  });
  it('N: an untouched medication gives null (never the scheduled date)', () => {
    expect(scheduleAnchorFor({ schedule_anchor_date: null })).toBeNull();
    expect(scheduleAnchorFor({})).toBeNull();
    expect(scheduleAnchorFor(null)).toBeNull();
  });
  it('the new time start takes the anchor from the series root (scheduleSource), nothing else', () => {
    expect(src).toContain('anchorDate: scheduleAnchorFor(scheduleSource),');
  });
});
