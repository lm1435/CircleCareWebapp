/**
 * REPORTS ON WEB: ONE MEDICATION = THE DOSE TIMES ADDED TOGETHER (owner decision 2026-12-02).
 * Real web adapters, real i18n, real env, over the shared templates mirrored from mobile
 * (mobile/src/__tests__/pdf/medicationLinkReports.test.ts covers the template internals).
 *
 * POSITIVE: a linked medication is listed ONCE with all its times; its adherence rows are summed.
 * NEGATIVE: medications added separately at the same name + dose are separate lines told apart by
 *           their time; a different dose is separate; an old-backend payload links through
 *           refill_group_id; an occurrence listed before its root opens no second line.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { queryClient } from '@/lib/queryClient';
import type { CalendarEvent } from '@/api/calendarEvents';
import type { AdherenceReport, AdherenceReportByMedication } from '@/api/medicationConfirmations';
import { generateCareSummaryHtml } from '../careSummaryPdf';
import { generateAdherenceReportHtml } from '../adherenceReportPdf';
import { groupMedications } from '../shared/careSummaryTemplate';
import { countPrintableMedications } from '../shared/reportWindows';
import { getDateInTimezone } from '@/utils/timezone';

const TZ = 'America/New_York';
const TODAY = getDateInTimezone(TZ);

const med = (id: string, time: string, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id,
  circle_id: 'c1',
  event_type: 'medication',
  title: 'Ibuprofen',
  medication_name: 'Ibuprofen',
  medication_dosage: '800 mg',
  scheduled_date: '2025-06-10',
  scheduled_time: time,
  recurrence_rule: 'daily',
  discontinued_at: null,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
  ...over,
});
/** Ibuprofen 800 mg at 8:00, 14:00 and 20:00, added together (web passes the API rows straight through). */
const linked = [
  med('a', '08:00:00', { medication_group_id: 'a' }),
  med('b', '14:00:00', { medication_group_id: 'a' }),
  med('c', '20:00:00', { medication_group_id: 'a' }),
];
/** Two Ibuprofen 800 mg added separately. */
const separate = [
  med('x', '05:00:00', { medication_group_id: 'x' }),
  med('y', '17:00:00', { medication_group_id: 'y' }),
];

const careSummary = (medications: CalendarEvent[]): string => {
  const html = generateCareSummaryHtml({
    recipientName: 'Ada Lovelace',
    recipientDob: null,
    recipientConditions: null,
    emergencyInfo: null,
    medications,
    careRecipientTimezone: TZ,
  });
  const start = html.indexOf('id="section-meds"');
  return html.slice(start, html.indexOf('id="section-doctors"'));
};
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

const row = (
  id: string,
  group: string | undefined,
  taken: number,
  total: number,
  over: Partial<AdherenceReportByMedication> = {}
): AdherenceReportByMedication => ({
  id,
  ...(group ? { medication_group_id: group } : {}),
  name: 'Ibuprofen',
  dosage: '800 mg',
  taken,
  not_marked: total - taken,
  skipped: 0,
  total,
  adherence_rate: Math.round((taken / total) * 100),
  ...over,
});
const adherence = (by_medication: AdherenceReportByMedication[], medications?: CalendarEvent[]): string => {
  const report: AdherenceReport = {
    period_days: 30,
    start_date: '2025-05-16',
    end_date: '2025-06-14',
    summary: {
      total_scheduled: 60,
      taken: 54,
      taken_late: 0,
      not_marked: 6,
      skipped: 0,
      adherence_rate: 90,
      trend: 'stable',
      trend_change: 0,
    },
    daily_breakdown: [],
    by_medication,
    time_breakdown: [],
  };
  return generateAdherenceReportHtml({
    report,
    careRecipientName: 'Ada Lovelace',
    circleName: "Ada's Circle",
    careRecipientTimezone: TZ,
    medications,
  });
};

beforeEach(async () => {
  if (i18n.language !== 'en') await i18n.changeLanguage('en');
  queryClient.clear();
});

describe('care summary: current medications table', () => {
  it('POSITIVE a linked 3-time medication is ONE line with all three times', () => {
    const section = careSummary(linked);
    expect(count(section, 'Ibuprofen')).toBe(1);
    for (const time of ['8:00 AM', '2:00 PM', '8:00 PM']) expect(section).toContain(time);
    expect(countPrintableMedications(linked, TODAY)).toBe(1);
  });

  it('POSITIVE the same whichever row the server lists first', () => {
    expect(count(careSummary([linked[2], linked[0], linked[1]]), 'Ibuprofen')).toBe(1);
  });

  it('NEGATIVE same name + dose added separately: two lines, each with only its own time', () => {
    const groups = groupMedications(separate, TODAY);
    expect(groups.map((g) => g.times)).toEqual([['05:00:00'], ['17:00:00']]);
    const section = careSummary(separate);
    expect(count(section, 'Ibuprofen')).toBe(2);
    expect(section).toContain('5:00 AM');
    expect(section).toContain('5:00 PM');
    expect(countPrintableMedications(separate, TODAY)).toBe(2);
  });

  it('NEGATIVE a linked med beside a separate one: two lines, the separate time not folded in', () => {
    const groups = groupMedications([...linked, separate[0]], TODAY);
    expect(groups.map((g) => g.times)).toEqual([['08:00:00', '14:00:00', '20:00:00'], ['05:00:00']]);
  });

  it('NEGATIVE a different dose is independent', () => {
    expect(
      groupMedications([med('x', '08:00:00'), med('y', '20:00:00', { medication_dosage: '400 mg' })], TODAY)
    ).toHaveLength(2);
  });

  it('NEGATIVE old backend: no medication_group_id, linked through refill_group_id', () => {
    const old = [
      med('a', '08:00:00'),
      med('b', '14:00:00', { refill_group_id: 'a' }),
      med('z', '05:00:00'),
    ];
    expect(groupMedications(old, TODAY).map((g) => g.times)).toEqual([
      ['08:00:00', '14:00:00'],
      ['05:00:00'],
    ]);
  });

  it('NEGATIVE an occurrence listed BEFORE its root opens no second line', () => {
    const virtual = med('b_2025-06-11', '14:00:00', { parent_event_id: 'b', is_virtual: true });
    const old = [virtual, med('a', '08:00:00'), med('b', '14:00:00', { refill_group_id: 'a' })];
    expect(groupMedications(old, TODAY)).toHaveLength(1);
  });
});

describe('linked times with DIFFERENT doses', () => {
  const pair = [
    med('a', '08:00:00', { medication_group_id: 'a', medication_dosage: '10 mg' }),
    med('b', '20:00:00', { medication_group_id: 'a', medication_dosage: '20 mg' }),
  ];

  it('POSITIVE the care summary prints one row per dose, each with its own time', () => {
    expect(groupMedications(pair, TODAY).map((g) => [g.dosage, g.times])).toEqual([
      ['10 mg', ['08:00:00']],
      ['20 mg', ['20:00:00']],
    ]);
    const section = careSummary(pair);
    expect(section).toContain('10 mg');
    expect(section).toContain('20 mg');
  });

  it('POSITIVE the adherence table keeps the counts per dose', () => {
    const html = adherence([
      row('a', 'a', 10, 10, { dosage: '10 mg' }),
      row('b', 'a', 5, 10, { dosage: '20 mg' }),
    ]);
    expect(html).toContain('10 mg');
    expect(html).toContain('20 mg');
    expect(html).not.toContain('75%');
  });

  it('NEGATIVE a blank dose stays blank, and a separate twin stays separate', () => {
    expect(groupMedications([pair[0], { ...pair[1], medication_dosage: null } as unknown as CalendarEvent], TODAY).map((g) => g.dosage)).toEqual(['10 mg', null]);
    const twin = med('x', '20:00:00', { medication_group_id: 'x', medication_dosage: '20 mg' });
    expect(groupMedications([...pair, twin], TODAY)).toHaveLength(3);
  });
});

describe('adherence report: by-medication table', () => {
  const section = (html: string): string => {
    const start = html.indexOf('By medication');
    return html.slice(start, html.indexOf('Daily breakdown', start));
  };

  it('POSITIVE the series of ONE linked medication are summed into one row', () => {
    const html = section(adherence([row('a', 'a', 9, 10), row('b', 'a', 10, 10), row('c', 'a', 8, 10)]));
    expect(count(html, 'Ibuprofen')).toBe(1);
    expect(html).toContain('90%');
  });

  it('NEGATIVE two medications added separately stay two rows, told apart by their times', () => {
    const html = section(adherence([row('x', 'x', 10, 10), row('y', 'y', 5, 10)], separate));
    expect(html).toContain('Ibuprofen (5:00 AM)');
    expect(html).toContain('Ibuprofen (5:00 PM)');
    expect(html).toContain('100%');
    expect(html).toContain('50%');
  });

  it('NEGATIVE a medication with a unique label prints its bare name (no times added)', () => {
    const html = section(adherence([row('a', 'a', 9, 10), row('b', 'a', 10, 10)], linked));
    expect(html).toContain('Ibuprofen');
    expect(html).not.toContain('Ibuprofen (');
  });

  // Review fix 2026-12-02: never merged by the name + dose label.
  it('NEGATIVE old backend (no medication_group_id on the rows): two series of one name + dose stay two rows', () => {
    const html = section(adherence([row('a', undefined, 9, 10), row('b', undefined, 5, 10)]));
    expect(count(html, 'Ibuprofen')).toBe(2);
    expect(html).toContain('90%');
    expect(html).toContain('50%');
  });

  it('POSITIVE old backend: a row that carries refill_group_id is summed into its owner', () => {
    const html = section(adherence([row('a', undefined, 10, 10), row('b', undefined, 5, 10, { refill_group_id: 'a' } as unknown as Partial<AdherenceReportByMedication>)]));
    expect(count(html, 'Ibuprofen')).toBe(1);
    expect(html).toContain('75%');
  });
});
