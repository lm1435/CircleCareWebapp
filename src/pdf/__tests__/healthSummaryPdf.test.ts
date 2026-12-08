/**
 * Web adapter for the unified Health summary: real i18n, real env, real shared template. Proves the
 * web wiring end to end (the `report.*` keys resolve from the `report` namespace in every base
 * language) and the file title. Layout, rules and tone are covered by the mobile template suites.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { queryClient } from '@/lib/queryClient';
import type { EmergencyInfo } from '@/api/emergencyInfo';
import type { CalendarEvent } from '@/api/calendarEvents';
import type { AdherenceReport } from '@/api/medicationConfirmations';
import {
  buildAsNeededPrior,
  generateHealthSummaryHtml,
  healthSummaryFileTitle,
  type WebHealthSummaryOptions,
} from '../healthSummaryPdf';
import { mapPdfKey } from '../pdfEnv';

const DENVER = 'America/Denver';

const emergencyInfo = {
  id: 'ei1',
  circle_id: 'c1',
  insurance_plans: [],
  primary_doctor_name: 'Dr. Grace Hopper',
  primary_doctor_specialty: 'Cardiology',
  primary_doctor_phone: '555-0100',
  additional_doctors: null,
  allergies: ['Peanuts'],
  medication_allergies: ['Penicillin'],
  medical_conditions: ['Hypertension'],
  blood_type: 'O+',
  emergency_contacts: [{ name: 'Charles Babbage', relationship: 'Friend', phone: '555-0199', is_primary: true }],
  advance_directives: null,
  has_dnr: false,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
} as unknown as EmergencyInfo;

const medication = {
  id: 'e1',
  circle_id: 'c1',
  event_type: 'medication',
  title: 'Metformin',
  medication_name: 'Metformin',
  medication_dosage: '500mg',
  scheduled_date: '2025-06-10',
  scheduled_time: '08:00:00',
  recurrence_rule: 'daily',
  discontinued_at: null,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
} as unknown as CalendarEvent;

const report = {
  period_days: 30,
  start_date: '2025-05-16',
  end_date: '2025-06-14',
  summary: {
    total_scheduled: 60,
    taken: 54,
    taken_late: 3,
    not_marked: 4,
    skipped: 2,
    adherence_rate: 90,
    trend: 'stable',
    trend_change: 0,
  },
  daily_breakdown: [],
  by_medication: [
    { id: 'm1', name: 'Metformin', dosage: '500mg', taken: 54, not_marked: 4, skipped: 2, total: 60, adherence_rate: 90 },
  ],
  time_breakdown: [{ time: '08:00', taken: 27, not_marked: 2, total: 30, adherence_rate: 90 }],
} as unknown as AdherenceReport;

const base = (over: Partial<WebHealthSummaryOptions> = {}): WebHealthSummaryOptions => ({
  recipientName: 'Ada Lovelace',
  recipientDob: '1950-12-10',
  recipientConditions: ['Diabetes'],
  careRecipientTimezone: DENVER,
  preparedBy: 'Charles Babbage',
  sections: { about: true, medications: true, doses: true, vitals: false, visitNotes: false, careNotes: false, asNeededLog: false },
  emergencyInfo,
  medications: [medication],
  report,
  ...over,
});

beforeEach(async () => {
  if (i18n.language !== 'en') await i18n.changeLanguage('en');
  queryClient.clear();
});

describe('mapPdfKey: the report namespace', () => {
  it('maps report.pdf.* and report.pattern.* onto report:', () => {
    expect(mapPdfKey('report.pdf.title')).toBe('report:pdf.title');
    expect(mapPdfKey('report.pattern.timeOfDay')).toBe('report:pattern.timeOfDay');
  });

  it('leaves every other namespace mapping alone (negative)', () => {
    expect(mapPdfKey('careSummary.pdf.primary')).toBe('emergency:careSummary.pdf.primary');
    expect(mapPdfKey('reportish.thing')).toBe('reportish.thing');
  });
});

describe('generateHealthSummaryHtml (web adapter)', () => {
  it('renders the document in English with no unresolved key', () => {
    const html = generateHealthSummaryHtml(base());
    expect(html).toMatch(/^\s*<!DOCTYPE html>/i);
    expect(html).toContain('Ada Lovelace');
    expect(html).toContain('Health summary');
    expect(html).toContain('About Ada');
    expect(html).toContain('Current medications');
    expect(html).toContain('Doses taken');
    expect(html).toContain('Prepared by Charles Babbage');
    expect(html).toContain('Confidential: contains protected health information.');
    expect(html).not.toMatch(/\b(report|careSummary|medicationHistory)\.[a-zA-Z]+\./);
    expect(html).not.toContain('{{');
  });

  it('renders every base language without a raw key (negative)', async () => {
    for (const lang of ['es', 'de', 'fr', 'it', 'pt']) {
      await i18n.changeLanguage(lang);
      const html = generateHealthSummaryHtml(base());
      expect(html).not.toMatch(/\b(report|careSummary|medicationHistory)\.[a-zA-Z]+\./);
      expect(html).not.toContain('{{');
      expect(html).not.toContain('Doses taken');
    }
  });

  it('renders Spanish headings', async () => {
    await i18n.changeLanguage('es');
    const html = generateHealthSummaryHtml(base());
    expect(html).toContain('Resumen de salud');
    expect(html).toContain('Datos de Ada');
    expect(html).toContain('Dosis tomadas');
  });

  it('leaves out an unticked section (negative)', () => {
    const html = generateHealthSummaryHtml(
      base({ sections: { about: true, medications: false, doses: false, vitals: false, visitNotes: false, careNotes: false, asNeededLog: false } })
    );
    expect(html).toContain('About Ada');
    expect(html).not.toContain('Current medications');
    expect(html).not.toContain('Doses taken');
  });

  it('prints no page number (the adapter never turns the Chromium margin box on)', () => {
    expect(generateHealthSummaryHtml(base())).not.toContain('counter(page)');
  });

  it('escapes the recipient name (negative)', () => {
    const html = generateHealthSummaryHtml(base({ recipientName: '<img src=x onerror=alert(1)>' }));
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

describe('buildAsNeededPrior and healthSummaryFileTitle', () => {
  it('counts doses before the period in the recipient zone; null without a wide report', () => {
    const wide = {
      start_date: '2026-10-02',
      as_needed: {
        medications: [
          {
            medication_name: 'Acetaminophen',
            medication_dosage: '500 mg',
            doses_given: 2,
            doses: [{ given_at: '2026-10-10T15:00:00Z' }, { given_at: '2026-11-05T15:00:00Z' }],
          },
        ],
      },
    } as unknown as Pick<AdherenceReport, 'start_date' | 'as_needed'>;
    expect(buildAsNeededPrior(wide, '2026-11-01', DENVER)!.counts).toEqual({ 'acetaminophen|500mg': 1 });
    expect(buildAsNeededPrior(null, '2026-11-01', DENVER)).toBeNull();
  });

  it('CircleCare_Health_Summary_<Name>[_<period>], with no path or reserved characters', () => {
    expect(healthSummaryFileTitle('Ada Lovelace')).toBe('CircleCare_Health_Summary_Ada_Lovelace');
    expect(healthSummaryFileTitle('Ada Lovelace', '90d')).toBe('CircleCare_Health_Summary_Ada_Lovelace_90d');
    expect(healthSummaryFileTitle(' A/B:C  D ')).toBe('CircleCare_Health_Summary_ABC_D');
  });
});

// Build 5: the es report split "500mg" across two lines. Template rules are covered on mobile; this proves the web wiring.
describe('web: the Dose column keeps a dose whole', () => {
  const body = (html: string) => html.slice(html.indexOf('<body'));

  it('P: the medication tables carry the whole-word rule in Spanish', async () => {
    await i18n.changeLanguage('es');
    const html = generateHealthSummaryHtml(base());
    expect(html).toContain('table.meds td:nth-child(2) { overflow-wrap: normal; word-break: normal; }');
    expect(body(html)).toContain('class="meds"');
  });

  it('N: an ordinary dose is never marked breakable', () => {
    expect(body(generateHealthSummaryHtml(base()))).not.toContain('class="longdose"');
  });
});
