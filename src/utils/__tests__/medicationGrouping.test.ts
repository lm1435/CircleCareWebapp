import * as grouping from '@/utils/medicationGrouping';
import {
  getMedicationGroupId,
  getMedSeriesAnalyticsFacts,
  getRosterDoseTime,
  indexSeriesContent,
  getSeriesRoot,
} from '@/utils/medicationGrouping';
import type { CalendarEvent } from '@/api/calendarEvents';

// MIRRORS mobile/src/__tests__/utils/medicationGrouping.test.ts so web and
// mobile agree on what "one medication" is.

// Minimal medication-event factory — only the fields the grouping utils read.
const med = (over: Partial<CalendarEvent>): CalendarEvent =>
  ({
    id: 'e1',
    event_type: 'medication',
    medication_name: null,
    title: '',
    medication_dosage: null,
    parent_event_id: null,
    ...over,
  }) as CalendarEvent;

describe('getSeriesRoot', () => {
  it('returns parent_event_id when set, else own id', () => {
    expect(getSeriesRoot(med({ id: 'child', parent_event_id: 'parent' }))).toBe('parent');
    expect(getSeriesRoot(med({ id: 'solo', parent_event_id: undefined }))).toBe('solo');
  });
});

describe('no name + dose grouping (owner decision 2026-12-02)', () => {
  // The dosage-edit ghost card: parent edited "10" -> "10mg", materialized
  // children still carry "10". They are ONE medication through the LINK
  // (series / group id), never through a name + dose key.
  const root = med({ id: 'root', medication_name: 'Escitalopram', medication_dosage: '10mg' });
  const staleChild = med({
    id: 'child',
    medication_name: 'Escitalopram',
    medication_dosage: '10',
    parent_event_id: 'root',
  });
  const virtual = med({
    id: 'root_2026-09-30',
    medication_name: 'Escitalopram',
    medication_dosage: '10mg',
    parent_event_id: 'root',
    is_virtual: true,
  });

  it('POSITIVE: a stale child and a virtual instance join their series by the link', () => {
    const pool = [root, staleChild, virtual];
    const index = indexSeriesContent(pool);
    expect(new Set(pool.map((e) => getMedicationGroupId(e, index)))).toEqual(new Set(['root']));
    // Root outside the window: still one group, through parent_event_id.
    const rootless = [staleChild, virtual];
    expect(
      new Set(rootless.map((e) => getMedicationGroupId(e, indexSeriesContent(rootless))))
    ).toEqual(new Set(['root']));
  });

  it('NEGATIVE: two medications added separately never share a group, even at the same name + dose', () => {
    const a = med({ id: 'a', medication_name: 'Lisinopril', medication_dosage: '10mg' });
    const b = med({ id: 'b', medication_name: 'Lisinopril', medication_dosage: '10 mg' });
    const index = indexSeriesContent([a, b]);
    expect(getMedicationGroupId(a, index)).not.toBe(getMedicationGroupId(b, index));
  });

  it('NEGATIVE: the name + dose keys are gone from the module', () => {
    const exported = Object.keys(grouping);
    expect(exported).not.toContain('getMedKey');
    expect(exported).not.toContain('getRosterMedKey');
  });
});

describe('getMedSeriesAnalyticsFacts', () => {
  // Fixed "now" so days_active is deterministic. 2026-08-17T03:30:00Z is still
  // 2026-08-16 in America/Denver — the case that catches anyone reaching for
  // browser-local time or `toISOString().split('T')[0]`.
  const NOW = new Date('2026-08-17T03:30:00Z');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const dosed = (over: Partial<CalendarEvent>): CalendarEvent =>
    med({
      medication_name: 'Lisinopril',
      medication_dosage: '10mg',
      scheduled_date: '2026-08-01',
      ...over,
    });

  // NOTE — these facts deliberately carry NO series count. Whole-medication
  // discontinue/reactivate counts the requests that went through, not a pool.

  it('measures days_active in the CARE RECIPIENT timezone, not the browser', () => {
    // 03:30Z on the 17th is still the 16th in Denver → 15 days, not 16.
    const target = dosed({ id: 'am', scheduled_date: '2026-08-01' });
    expect(getMedSeriesAnalyticsFacts([target], target, 'America/Denver').daysActive).toBe(15);
    // Same instant in Europe/Madrid is already the 17th → 16 days.
    expect(getMedSeriesAnalyticsFacts([target], target, 'Europe/Madrid').daysActive).toBe(16);
  });

  it('uses the EARLIEST known occurrence, so a clicked child does not shorten it', () => {
    const root = dosed({ id: 'root', scheduled_date: '2026-06-01' });
    const child = dosed({ id: 'child', parent_event_id: 'root', scheduled_date: '2026-08-10' });
    expect(getMedSeriesAnalyticsFacts([root, child], child, 'America/Denver').daysActive).toBe(76);
  });

  it('never returns a negative duration for a future-dated series', () => {
    const future = dosed({ id: 'f', scheduled_date: '2027-01-01' });
    expect(getMedSeriesAnalyticsFacts([future], future, 'America/Denver').daysActive).toBe(0);
  });

  it('reports had_confirmations from any loaded occurrence of the same (LINKED) med', () => {
    const plain = dosed({ id: 'am' });
    expect(getMedSeriesAnalyticsFacts([plain], plain, 'America/Denver').hadConfirmations).toBe(
      false
    );
    const answered = dosed({
      id: 'pm',
      refill_group_id: 'am',
      confirmation: {
        status: 'taken',
        confirmed_at: '2026-08-02T15:00:00Z',
        confirmed_by: 'u1',
      },
    } as Partial<CalendarEvent>);
    expect(
      getMedSeriesAnalyticsFacts([plain, answered], plain, 'America/Denver').hadConfirmations
    ).toBe(true);
  });

  it('ignores a confirmation on a DIFFERENT medication', () => {
    const target = dosed({ id: 'am' });
    const otherMed = dosed({
      id: 'other',
      medication_dosage: '20mg',
      confirmation: {
        status: 'taken',
        confirmed_at: '2026-08-02T15:00:00Z',
        confirmed_by: 'u1',
      },
    } as Partial<CalendarEvent>);
    expect(
      getMedSeriesAnalyticsFacts([target, otherMed], target, 'America/Denver').hadConfirmations
    ).toBe(false);
  });

  it('degrades to safe zeros rather than throwing on a malformed date', () => {
    const bad = dosed({ id: 'bad', scheduled_date: 'not-a-date' });
    expect(getMedSeriesAnalyticsFacts([bad], bad, 'America/Denver')).toEqual({
      daysActive: 0,
      hadConfirmations: false,
    });
  });
});

describe('getRosterDoseTime (roster card = the SERIES time, owner report 1.4.0)', () => {
  const root = med({ id: 'p', medication_name: 'Zyrtec', scheduled_time: '07:15:00', recurrence_rule: 'daily' });
  const frozen = med({ id: 'c', parent_event_id: 'p', medication_name: 'Zyrtec', scheduled_time: '07:00:00' });
  const virt = med({ id: 'p_2099-01-02', parent_event_id: 'p', is_virtual: true, medication_name: 'Zyrtec', scheduled_time: '07:15:00' });

  it('a materialized child (a logged dose) takes its series root\'s current time', () => {
    expect(getRosterDoseTime(frozen, indexSeriesContent([frozen, root]))).toBe('07:15:00');
  });
  it('with the root outside the window, a virtual instance stands in for it', () => {
    expect(getRosterDoseTime(frozen, indexSeriesContent([frozen, virt]))).toBe('07:15:00');
  });
  it('roots and virtual rows keep their own time', () => {
    const idx = indexSeriesContent([frozen, root, virt]);
    expect(getRosterDoseTime(root, idx)).toBe('07:15:00');
    expect(getRosterDoseTime(virt, idx)).toBe('07:15:00');
  });
  it('falls back to the row\'s own time when nothing of its series is loaded', () => {
    expect(getRosterDoseTime(frozen, indexSeriesContent([frozen]))).toBe('07:00:00');
    expect(getRosterDoseTime(med({ id: 'x' }), new Map())).toBeNull();
  });
});
