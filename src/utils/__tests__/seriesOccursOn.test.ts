/**
 * 1.4.6 H20: the client port of `seriesOccursOn` (src/utils/recurrence.ts) against the BACKEND's own fixture file
 * (`backend/scripts/fixtures/schedule-period-parity.json`, copied to `__tests__/fixtures/`). The server answers
 * the day by day with the same file, so the port and the server cannot drift apart. Same test on web.
 */
import fixtureFile from './fixtures/schedule-period-parity.json';
import {
  addDays,
  dateMatchesRecurrence,
  seriesLastPossibleDate,
  seriesOccursOn,
  type ScheduleSeriesRoot,
} from '../recurrence';

interface FixtureCase {
  name: string;
  root: ScheduleSeriesRoot;
  window: [string, string];
  fallback?: boolean;
  edited: boolean;
  onDays: string[];
}
const CASES = (fixtureFile as unknown as { cases: FixtureCase[] }).cases;

function days(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

describe('seriesOccursOn port: the backend fixture file', () => {
  it('P the fixture has every kind of case', () => {
    expect(CASES.filter((c) => !c.edited).length).toBeGreaterThanOrEqual(10);
    expect(CASES.filter((c) => c.edited && !c.fallback).length).toBeGreaterThanOrEqual(10);
    expect(CASES.filter((c) => c.fallback).length).toBeGreaterThanOrEqual(5);
  });

  it.each(CASES.map((c) => [c.name, c] as const))('P the port agrees with the backend fixtures: %s', (_n, c) => {
    const got = days(c.window[0], c.window[1]).filter((d) => {
      const hit = seriesOccursOn(c.root, d);
      return c.edited ? hit : hit && (!c.root.recurrence_end_date || d <= c.root.recurrence_end_date);
    });
    expect(got).toEqual(c.onDays);
  });

  it('P an untouched root answers exactly like dateMatchesRecurrence', () => {
    for (const c of CASES.filter((x) => !x.edited)) {
      for (const d of days(c.window[0], c.window[1])) {
        const old = dateMatchesRecurrence(
          d,
          c.root.scheduled_date,
          c.root.recurrence_rule,
          c.root.recurrence_days ?? undefined,
          false,
        );
        expect([c.name, d, seriesOccursOn(c.root, d)]).toEqual([c.name, d, old]);
      }
    }
  });

  it('N a day owned by an old period is answered by that period, not by the new rule', () => {
    const root: ScheduleSeriesRoot = {
      scheduled_date: '2026-11-01',
      recurrence_rule: 'daily',
      recurrence_anchor_date: '2026-11-10',
      recurrence_history: [
        { from: '2026-11-01', to: '2026-11-09', rule: 'weekly', days: [1], anchor: '2026-11-01', end: null },
      ],
    };
    expect(seriesOccursOn(root, '2026-11-02')).toBe(true); // a Monday, the old weekly rule
    expect(seriesOccursOn(root, '2026-11-03')).toBe(false); // the old rule owns it, even though daily would say yes
    expect(seriesOccursOn(root, '2026-11-11')).toBe(true);
  });

  it('N an unreadable history never throws and answers by the current rule', () => {
    const root: ScheduleSeriesRoot = {
      scheduled_date: '2026-11-01',
      recurrence_rule: 'daily',
      recurrence_anchor_date: '2026-11-05',
      recurrence_history: 'not an array',
    };
    expect(() => seriesOccursOn(root, '2026-11-06')).not.toThrow();
    expect(seriesOccursOn(root, '2026-11-06')).toBe(true);
    expect(seriesOccursOn(root, '2026-11-04')).toBe(false);
  });

  it('P the loop bound is the later of the row end and the last period end', () => {
    const root: ScheduleSeriesRoot = {
      scheduled_date: '2026-11-01',
      recurrence_rule: 'daily',
      recurrence_end_date: '2026-11-20',
      recurrence_anchor_date: '2026-11-10',
      recurrence_history: [
        { from: '2026-11-01', to: '2026-11-09', rule: 'daily', days: null, anchor: '2026-11-01', end: null },
      ],
    };
    expect(seriesLastPossibleDate(root)).toBe('2026-11-20');
    expect(seriesLastPossibleDate({ ...root, recurrence_end_date: null })).toBeNull();
  });
});

describe('1.4.6 H20: schedule_anchor_date (the only key the API sends)', () => {
  const root: ScheduleSeriesRoot = {
    scheduled_date: '2026-11-01',
    recurrence_rule: 'custom:2',
    schedule_anchor_date: '2026-11-10',
  };
  it('P measures from the anchor: 11-10 and every other day after', () => {
    expect(seriesOccursOn(root, '2026-11-10')).toBe(true);
    expect(seriesOccursOn(root, '2026-11-12')).toBe(true);
    expect(seriesOccursOn(root, '2026-11-11')).toBe(false);
  });
  it('N days before the anchor are never computed locally (the history is not on the client)', () => {
    expect(seriesOccursOn(root, '2026-11-08')).toBe(false);
    expect(seriesOccursOn(root, '2026-11-01')).toBe(false);
  });
  it('N no key: exactly the old rule from scheduled_date', () => {
    const plain: ScheduleSeriesRoot = { scheduled_date: '2026-11-01', recurrence_rule: 'custom:2' };
    expect(seriesOccursOn(plain, '2026-11-03')).toBe(true);
    expect(seriesOccursOn(plain, '2026-11-02')).toBe(false);
  });
});
