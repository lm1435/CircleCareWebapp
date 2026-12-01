import { describe, expect, it } from 'vitest';
import {
  DOCTOR_REPORT_PERIODS,
  DEFAULT_DOCTOR_REPORT_PERIOD,
  careSummaryEventsWindow,
  doctorReportPath,
  doctorReportPreTicks,
  isDoctorReportPeriod,
  parseDoctorReportEntry,
  periodDays,
  widePeriodFor,
} from '../doctorReport';

describe('doctorReport rules', () => {
  it('P: the six periods in order, 30 days by default', () => {
    expect(DOCTOR_REPORT_PERIODS).toEqual(['7d', '14d', '30d', '60d', '90d', 'all']);
    expect(DEFAULT_DOCTOR_REPORT_PERIOD).toBe('30d');
  });

  it('N: anything else is not a period', () => {
    for (const bad of ['', '1d', '30', 'ALL', '7d; drop', 'Margaret']) expect(isDoctorReportPeriod(bad)).toBe(false);
  });

  it('periodDays / widePeriodFor: Nd -> N and 2N; All time -> null', () => {
    expect(periodDays('14d')).toBe(14);
    expect(periodDays('all')).toBeNull();
    expect(widePeriodFor('7d')).toBe('14d');
    expect(widePeriodFor('90d')).toBe('180d');
    expect(widePeriodFor('all')).toBeNull();
  });

  it.each([
    ['today', true, [true, true, true, false, false, false, false]],
    ['meds_history', true, [true, true, true, false, false, false, false]],
    ['emergency_icon', true, [true, true, false, false, false, false, false]],
    ['today', false, [true, true, false, false, false, false, false]],
    ['meds_history', false, [true, true, false, false, false, false, false]],
  ] as const)('pre-ticks from %s (premium %s)', (entry, premium, expected) => {
    const t = doctorReportPreTicks(entry, premium);
    expect([t.about, t.medications, t.doses, t.vitals, t.visitNotes, t.careNotes, t.asNeededLog]).toEqual(expected);
  });

  it('N: an unknown entry parses to the Emergency default; known ones pass through', () => {
    expect(parseDoctorReportEntry('today')).toBe('today');
    expect(parseDoctorReportEntry('meds_history')).toBe('meds_history');
    // 'emergency_link' was never sent by any entry point and is no longer a value.
    for (const bad of [null, undefined, '', 'TODAY', 'x', 'emergency_link']) expect(parseDoctorReportEntry(bad)).toBe('emergency_icon');
  });

  it('the page path carries the entry', () => {
    expect(doctorReportPath('c1', 'today')).toBe('/circles/c1/report?from=today');
  });

  it('medication window is today +/- 30 as date strings, roster mode with as-needed', () => {
    expect(careSummaryEventsWindow('2026-03-15')).toEqual({
      start_date: '2026-02-13',
      end_date: '2026-04-14',
      event_type: 'medication',
      includeDiscontinued: true,
      includeInactiveRoots: true,
      includeAsNeeded: true,
    });
  });
});
