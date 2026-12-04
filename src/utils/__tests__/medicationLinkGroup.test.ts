import type { CalendarEvent } from '@/api/calendarEvents';
import {
  getMedicationGroupId,
  getMedSeriesAnalyticsFacts,
  indexSeriesContent,
  otherDoseTimes,
  sortDoseTimes,
} from '@/utils/medicationGrouping';
import { countDistinctMedications } from '@/utils/medicationCount';
import {
  linkRecoveryAttempt,
  pickRecoveredPrimaryId,
  primaryRecoveryWindow,
  PRIMARY_RECOVERY_SKEW_MS,
  PRIMARY_RECOVERY_WINDOW_DAYS,
} from '@/utils/recoverPrimaryDoseId';

// ONE MEDICATION = THE DOSE TIMES ADDED TOGETHER IN ONE FORM (owner decision
// 2026-12-02). The extra times point at the first row (`refill_group_id`), and
// the backend stamps every row with the computed `medication_group_id`.
// Medications added SEPARATELY are independent, even at the same name and dose.
// Mirrors mobile/src/__tests__/utils/medicationGrouping.test.ts.

const OWNER = '11111111-1111-4111-8111-111111111111';
const AFTERNOON = '22222222-2222-4222-8222-222222222222';
const EVENING = '33333333-3333-4333-8333-333333333333';
const SEPARATE = '44444444-4444-4444-8444-444444444444';

const med = (over: Partial<CalendarEvent>): CalendarEvent =>
  ({
    id: 'e1',
    circle_id: 'c1',
    event_type: 'medication',
    title: 'Ibuprofen',
    medication_name: 'Ibuprofen',
    medication_dosage: '800 mg',
    parent_event_id: null,
    recurrence_rule: 'daily',
    scheduled_date: '2026-08-01',
    scheduled_time: '08:00:00',
    created_at: '2026-08-01T12:00:00Z',
    updated_at: '2026-08-01T12:00:00Z',
    ...over,
  }) as CalendarEvent;

/** Current backend: every row carries `medication_group_id`; the list has no `refill_group_id`. */
const linkedNew = (): CalendarEvent[] => [
  med({ id: OWNER, scheduled_time: '08:00:00', medication_group_id: OWNER }),
  med({ id: AFTERNOON, scheduled_time: '14:00:00', medication_group_id: OWNER }),
  med({ id: EVENING, scheduled_time: '20:00:00', medication_group_id: OWNER }),
];
/** Old backend: no `medication_group_id`, the extra times point at the owner. */
const linkedOld = (): CalendarEvent[] => [
  med({ id: OWNER, scheduled_time: '08:00:00' }),
  med({ id: AFTERNOON, scheduled_time: '14:00:00', refill_group_id: OWNER }),
  med({ id: EVENING, scheduled_time: '20:00:00', refill_group_id: OWNER }),
];
const separate = (over: Partial<CalendarEvent> = {}): CalendarEvent =>
  med({ id: SEPARATE, scheduled_time: '05:00:00', ...over });

describe('getMedicationGroupId', () => {
  it('POSITIVE current backend: every linked row resolves to the owner id', () => {
    const rows = linkedNew();
    const index = indexSeriesContent(rows);
    expect(rows.map((r) => getMedicationGroupId(r, index))).toEqual([OWNER, OWNER, OWNER]);
  });

  it('POSITIVE old backend (no medication_group_id): linked rows still group via refill_group_id', () => {
    const rows = linkedOld();
    const index = indexSeriesContent(rows);
    expect(rows.map((r) => getMedicationGroupId(r, index))).toEqual([OWNER, OWNER, OWNER]);
  });

  it('NEGATIVE two UNLINKED meds with identical name + dose are two groups', () => {
    const a = med({ id: OWNER });
    const b = separate();
    const index = indexSeriesContent([a, b]);
    expect(getMedicationGroupId(a, index)).toBe(OWNER);
    expect(getMedicationGroupId(b, index)).toBe(SEPARATE);
  });

  it('NEGATIVE a virtual instance listed BEFORE its root resolves to the root group, never its own id', () => {
    const virtual = med({
      id: `${AFTERNOON}_2026-08-11`,
      parent_event_id: AFTERNOON,
      is_virtual: true,
      scheduled_time: '14:00:00',
    });
    const rows = [virtual, ...linkedOld()];
    const index = indexSeriesContent(rows);
    expect(getMedicationGroupId(virtual, index)).toBe(OWNER);
  });

  it('NEGATIVE a materialized child whose root is NOT loaded falls back to the ROOT id, never its own', () => {
    const child = med({ id: 'child-9', parent_event_id: AFTERNOON, recurrence_rule: null });
    expect(getMedicationGroupId(child, indexSeriesContent([child]))).toBe(AFTERNOON);
    expect(getMedicationGroupId(child)).toBe(AFTERNOON);
  });

  it('a child the backend could not stamp joins its series through a virtual stand-in', () => {
    const virtual = med({
      id: `${AFTERNOON}_2026-08-11`,
      parent_event_id: AFTERNOON,
      is_virtual: true,
      medication_group_id: OWNER,
    });
    const child = med({ id: 'child-9', parent_event_id: AFTERNOON, recurrence_rule: null });
    expect(getMedicationGroupId(child, indexSeriesContent([child, virtual]))).toBe(OWNER);
  });
});

describe('countDistinctMedications (the "more meds" step)', () => {
  it('POSITIVE a linked three-time medication counts ONCE (current backend)', () => {
    expect(countDistinctMedications(linkedNew())).toBe(1);
  });

  it('POSITIVE a linked twice-daily medication counts ONCE on an old backend (refill_group_id)', () => {
    expect(countDistinctMedications(linkedOld().slice(0, 2))).toBe(1);
  });

  it('POSITIVE expanded occurrences of the linked times still count once', () => {
    const rows = [
      ...linkedOld(),
      med({ id: `${OWNER}_2026-08-11`, parent_event_id: OWNER, is_virtual: true }),
      med({ id: `${EVENING}_2026-08-11`, parent_event_id: EVENING, is_virtual: true }),
    ];
    expect(countDistinctMedications(rows)).toBe(1);
  });

  it('NEGATIVE a linked time with a DIFFERENT dose counts as another medication (owner decision 2026-12-03)', () => {
    const rows = linkedNew().map((r, i) => (i === 2 ? { ...r, medication_dosage: '600mg' } : r));
    expect(countDistinctMedications(rows)).toBe(2);
  });

  it('POSITIVE linked doses that differ only by spacing or capitals count once', () => {
    const rows = linkedNew().map((r, i) => ({ ...r, medication_dosage: i === 0 ? '10 mg' : '10MG' }));
    expect(countDistinctMedications(rows)).toBe(1);
  });

  it('NEGATIVE two separately added meds of the same name + dose count TWICE', () => {
    expect(countDistinctMedications([med({ id: OWNER }), separate()])).toBe(2);
  });

  it('NEGATIVE a linked med plus a separate one is two, not one and not four', () => {
    expect(countDistinctMedications([...linkedNew(), separate({ medication_group_id: SEPARATE })])).toBe(2);
  });

  it('NEGATIVE an occurrence listed BEFORE its root does not add a medication', () => {
    const virtual = med({ id: `${EVENING}_2026-08-11`, parent_event_id: EVENING, is_virtual: true });
    expect(countDistinctMedications([virtual, ...linkedOld()])).toBe(1);
  });

  it('non-medication rows are ignored; a non-array is unknown (null), never 0', () => {
    expect(
      countDistinctMedications([...linkedNew(), { id: 't1', event_type: 'task' } as CalendarEvent])
    ).toBe(1);
    expect(countDistinctMedications(undefined)).toBeNull();
    expect(countDistinctMedications([])).toBe(0);
  });
});

describe('dose times of one medication', () => {
  it('sortDoseTimes: clock order, one entry per HH:MM whatever the seconds', () => {
    expect(sortDoseTimes(['20:00:00', '08:00', '14:00:00', '08:00:00'])).toEqual([
      '08:00',
      '14:00:00',
      '20:00:00',
    ]);
  });

  it('POSITIVE otherDoseTimes: chronological, without the row own time', () => {
    const times = ['20:00', '08:00', '14:00'];
    expect(otherDoseTimes(times, '08:00')).toEqual(['14:00', '20:00']);
    expect(otherDoseTimes(times, '14:00:00')).toEqual(['08:00', '20:00']);
    expect(otherDoseTimes(times, '20:00')).toEqual(['08:00', '14:00']);
  });

  it('NEGATIVE otherDoseTimes of a one-time medication is empty', () => {
    expect(otherDoseTimes(['05:00'], '05:00:00')).toEqual([]);
  });
});

describe('getMedSeriesAnalyticsFacts follows the link', () => {
  const confirmation = { status: 'taken', confirmed_at: '2026-08-02T15:00:00Z', confirmed_by: 'u1' };

  it('POSITIVE a confirmation on a LINKED time counts for the medication', () => {
    const [owner, afternoon] = linkedOld();
    const answered = { ...afternoon, confirmation } as CalendarEvent;
    expect(
      getMedSeriesAnalyticsFacts([owner, answered], owner, 'America/Denver').hadConfirmations
    ).toBe(true);
  });

  it('NEGATIVE a separately added same-name same-dose med lends neither its confirmations nor its start date', () => {
    const target = med({ id: OWNER, scheduled_date: '2026-08-01' });
    const other = { ...separate({ scheduled_date: '2020-01-01' }), confirmation } as CalendarEvent;
    const now = new Date('2026-08-11T18:00:00Z');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    try {
      expect(getMedSeriesAnalyticsFacts([target, other], target, 'America/Denver')).toEqual({
        daysActive: 10,
        hadConfirmations: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('pickRecoveredPrimaryId (the primary saved but its id never came back)', () => {
  const SAVED_AT = Date.parse('2026-08-10T15:00:00Z');
  const print = { name: 'Ibuprofen', dosage: '800 mg', scheduledTime: '08:00', savedAfterMs: SAVED_AT };
  const fresh = (over: Partial<CalendarEvent> = {}): CalendarEvent =>
    med({ id: OWNER, created_at: '2026-08-10T15:00:02Z', ...over });

  it('POSITIVE exactly one matching root created by this save is the primary', () => {
    expect(pickRecoveredPrimaryId([fresh(), separate()], print)).toBe(OWNER);
    // The list carries the link as `medication_group_id` (its own id on an owner).
    expect(pickRecoveredPrimaryId([fresh({ medication_group_id: OWNER })], print)).toBe(OWNER);
  });

  it('POSITIVE the root and its own virtual occurrences are one candidate', () => {
    const virtual = fresh({ id: `${OWNER}_2026-08-11`, parent_event_id: OWNER, is_virtual: true });
    expect(pickRecoveredPrimaryId([virtual, fresh()], print)).toBe(OWNER);
  });

  it('NEGATIVE two candidates: never guess', () => {
    expect(pickRecoveredPrimaryId([fresh(), fresh({ id: SEPARATE })], print)).toBeNull();
  });

  it('NEGATIVE an older same-name same-dose same-time medication is not this save', () => {
    const old = fresh({ created_at: new Date(SAVED_AT - PRIMARY_RECOVERY_SKEW_MS - 1000).toISOString() });
    expect(pickRecoveredPrimaryId([old], print)).toBeNull();
  });

  it('NEGATIVE a row that points at another one is somebody else extra time, never a primary', () => {
    expect(pickRecoveredPrimaryId([fresh({ refill_group_id: SEPARATE })], print)).toBeNull();
    expect(pickRecoveredPrimaryId([fresh({ medication_group_id: SEPARATE })], print)).toBeNull();
  });

  it('NEGATIVE a different dose, a different time, or nothing loaded: null', () => {
    expect(pickRecoveredPrimaryId([fresh({ medication_dosage: '200 mg' })], print)).toBeNull();
    expect(pickRecoveredPrimaryId([fresh({ scheduled_time: '09:00:00' })], print)).toBeNull();
    expect(pickRecoveredPrimaryId([], print)).toBeNull();
    expect(pickRecoveredPrimaryId(undefined, print)).toBeNull();
  });
});

// Review fix 2026-12-02: the server may roll the first dose to the next chosen weekday (up to six days on).
describe('link recovery: the lookup window and one attempt per save', () => {
  const addDaysUtc = (ymd: string, n: number) => {
    const d = new Date(`${ymd}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };

  it('POSITIVE the window reads seven days past the saved start (a start rolled to next week is inside it)', () => {
    expect(PRIMARY_RECOVERY_WINDOW_DAYS).toBe(7);
    const window = primaryRecoveryWindow('2026-12-02', addDaysUtc);
    expect(window).toEqual({ start_date: '2026-12-02', end_date: '2026-12-09' });
    // Saved on a Wednesday for "Tuesdays": the root sits on the 8th.
    expect('2026-12-08' <= window.end_date).toBe(true);
  });

  it('NEGATIVE the window is never the old two days, and never starts before the save', () => {
    const window = primaryRecoveryWindow('2026-12-02', addDaysUtc);
    expect(window.end_date).not.toBe('2026-12-03');
    expect(window.start_date).toBe('2026-12-02');
  });

  it('POSITIVE three extra times waiting on one attempt: ONE lookup, ONE analytics event, the id for the first asker', async () => {
    const lookup = vi.fn().mockResolvedValue('owner-1');
    const report = vi.fn();
    const attempt = linkRecoveryAttempt(lookup, report);
    expect(await attempt.run()).toBe('owner-1');
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(true);
  });

  it('NEGATIVE a failed lookup is reported ONCE for the attempt, not once per extra time; Retry opens a new attempt', async () => {
    const lookup = vi.fn().mockResolvedValue(undefined);
    const report = vi.fn();
    const attempt = linkRecoveryAttempt(lookup, report);
    expect(await attempt.run()).toBeUndefined();
    expect(await attempt.run()).toBeUndefined();
    expect(await attempt.run()).toBeUndefined();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(report.mock.calls).toEqual([[false]]);
    attempt.again();
    lookup.mockResolvedValue('owner-1');
    expect(await attempt.run()).toBe('owner-1');
    expect(report.mock.calls).toEqual([[false], [true]]);
  });
});
