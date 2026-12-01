import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@/i18n';

// The unified "Report for the doctor" export (docs/plans/unified-doctor-report.md sections 4, 5, 8).
// Real hook, real mirrored template, real `queryClient` singleton; the network, the print dialog, the toast and
// the analytics sink are stubs.

vi.mock('@/api/calendarEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/calendarEvents')>()),
  getEvents: vi.fn(),
}));
vi.mock('@/api/circleMembers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/circleMembers')>()),
  getCircleDetail: vi.fn(),
}));
vi.mock('@/api/emergencyInfo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/emergencyInfo')>()),
  getEmergencyInfo: vi.fn(),
}));
vi.mock('@/api/eventNotes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/eventNotes')>()),
  getEventNotesInRange: vi.fn(),
}));
vi.mock('@/api/careNotes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/careNotes')>()),
  getCareNotes: vi.fn(),
}));
vi.mock('@/api/medicationConfirmations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/medicationConfirmations')>()),
  getAdherenceReport: vi.fn(),
}));
vi.mock('@/api/vitals', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/vitals')>()),
  getVitals: vi.fn(),
}));
vi.mock('@/api/providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/providers')>()),
  getProviders: vi.fn(),
  getProviderVisits: vi.fn(),
}));
vi.mock('@/pdf/printHtml', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/pdf/printHtml')>()),
  printHtml: vi.fn(),
}));

const showToast = vi.fn();
vi.mock('@/components/ui', () => ({ useToast: () => ({ showToast }) }));

vi.mock('@/lib/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/analytics')>();
  return {
    ...actual,
    Analytics: {
      ...actual.Analytics,
      doctorReportCreated: vi.fn(),
      doctorReportFailed: vi.fn(),
      doctorReportSectionSkipped: vi.fn(),
    },
  };
});

import { getEvents } from '@/api/calendarEvents';
import { getCareNotes, type CareNote } from '@/api/careNotes';
import { getCircleDetail, type CircleDetail } from '@/api/circleMembers';
import { getEmergencyInfo } from '@/api/emergencyInfo';
import { getEventNotesInRange, type EventNoteRangeItem } from '@/api/eventNotes';
import { getAdherenceReport, type AdherenceReport } from '@/api/medicationConfirmations';
import { getProviders, getProviderVisits } from '@/api/providers';
import { getVitals, type HealthVital } from '@/api/vitals';
import { Analytics } from '@/lib/analytics';
import { doctorReportPreTicks, type DoctorReportTicks } from '@/lib/doctorReport';
import { queryClient } from '@/lib/queryClient';
import { PrintError, printHtml } from '@/pdf/printHtml';
import { useAuthStore } from '@/store/authStore';
import { addDaysToDateString } from '@/pdf/shared/medicationSelection';
import { getDateInTimezone } from '@/utils/timezone';
import {
  useDoctorReportExport,
  type DoctorReportRequest,
} from '@/hooks/useDoctorReportExport';

const CIRCLE_ID = 'circle-1';
const TZ = 'America/Denver';

const circle: CircleDetail = {
  id: CIRCLE_ID,
  name: "Margaret's Care Team",
  recipient_name: 'Margaret Alvarez',
  recipient_photo_url: null,
  recipient_dob: '1948-03-12',
  recipient_conditions: [],
  owner_id: 'owner-1',
  created_at: '2026-01-01T00:00:00.000Z',
  is_self_care: false,
  care_recipient_timezone: TZ,
  members: [],
  access_level: 'full',
  is_premium_circle: true,
  can_edit: true,
  view_only: false,
};

function report(over: Partial<AdherenceReport> = {}): AdherenceReport {
  return {
    period_days: 30,
    start_date: '2026-10-31',
    end_date: '2026-11-30',
    summary: {
      total_scheduled: 40,
      taken: 36,
      taken_late: 2,
      not_marked: 4,
      skipped: 0,
      adherence_rate: 90,
      trend: 'stable',
      trend_change: 0,
    },
    daily_breakdown: [],
    by_medication: [],
    time_breakdown: [],
    as_needed: { medications: [] },
    ...over,
  } as AdherenceReport;
}

const vitalRow: HealthVital = {
  id: 'v1',
  circle_id: CIRCLE_ID,
  vital_type: 'heart_rate',
  value1: 72,
  value2: null,
  unit: 'bpm',
  recorded_at: '2026-11-20T15:00:00.000Z',
  notes: null,
} as unknown as HealthVital;

function visitNote(): EventNoteRangeItem {
  return {
    id: 'vn1',
    body: 'Visit body UNIQUE-VISIT-TEXT',
    created_at: '2026-11-10T00:00:00.000Z',
    author: { first_name: 'Ana', last_name: 'Lopez' },
    event: { id: 'e1', title: 'Cardiology', scheduled_date: '2026-11-10', event_type: 'appointment' },
  };
}

function careNote(): CareNote {
  return {
    id: 'cn1',
    circle_id: CIRCLE_ID,
    author_id: 'u1',
    note_date: '2026-11-12',
    body: 'Care body UNIQUE-CARE-TEXT',
    mood: 'good',
    categories: [],
    created_at: '2026-11-12T00:00:00.000Z',
    updated_at: '2026-11-12T00:00:00.000Z',
    author: { id: 'u1', first_name: 'Ben', last_name: 'Ortiz' },
  } as unknown as CareNote;
}

const NONE: DoctorReportTicks = {
  about: false,
  medications: false,
  doses: false,
  vitals: false,
  visitNotes: false,
  careNotes: false,
  asNeededLog: false,
};

function request(
  over: Partial<Omit<DoctorReportRequest, 'sections'>> & { sections?: Partial<DoctorReportTicks> } = {}
): DoctorReportRequest {
  return {
    period: '30d',
    entry: 'meds_history',
    hasAsNeededMedication: false,
    ...over,
    sections: { ...doctorReportPreTicks('emergency_icon', true), ...(over.sections ?? {}) },
  };
}

async function create(req: DoctorReportRequest) {
  const { result } = renderHook(() => useDoctorReportExport(CIRCLE_ID));
  let outcome!: Awaited<ReturnType<typeof result.current.createReport>>;
  await act(async () => {
    outcome = await result.current.createReport(req);
  });
  return { outcome, result };
}

const lastHtml = (): string => {
  const call = vi.mocked(printHtml).mock.calls.at(-1);
  if (!call) throw new Error('printHtml was not called');
  return call[0].html;
};

beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  vi.mocked(getCircleDetail).mockResolvedValue(circle);
  vi.mocked(getEmergencyInfo).mockResolvedValue(null as never);
  vi.mocked(getEvents).mockResolvedValue([]);
  vi.mocked(getAdherenceReport).mockResolvedValue(report());
  vi.mocked(getVitals).mockResolvedValue([vitalRow]);
  vi.mocked(getEventNotesInRange).mockResolvedValue([visitNote()]);
  vi.mocked(getCareNotes).mockResolvedValue({ notes: [careNote()], today: '2026-11-30', timezone: TZ } as never);
  vi.mocked(getProviders).mockResolvedValue([]);
  vi.mocked(getProviderVisits).mockResolvedValue({ visits: [] } as never);
  vi.mocked(printHtml).mockResolvedValue(undefined);
  useAuthStore.setState({ user: null });
});

describe('useDoctorReportExport: only what is ticked is fetched', () => {
  it('P: About + Current medications only: circle, emergency info and the medication window; nothing else is requested', async () => {
    const { outcome } = await create(request());
    expect(outcome).toEqual({ ok: true, skipped: [] });
    expect(getCircleDetail).toHaveBeenCalledTimes(1);
    expect(getEmergencyInfo).toHaveBeenCalledTimes(1);
    expect(getEvents).toHaveBeenCalledTimes(1);
    // N: every unticked section made zero requests.
    expect(getAdherenceReport).not.toHaveBeenCalled();
    expect(getVitals).not.toHaveBeenCalled();
    expect(getEventNotesInRange).not.toHaveBeenCalled();
    expect(getCareNotes).not.toHaveBeenCalled();
    expect(printHtml).toHaveBeenCalledTimes(1);
  });

  it('N: nothing ticked but Visit notes: no emergency info, no medication window, no report', async () => {
    await create(request({ sections: { ...NONE, visitNotes: true } }));
    expect(getEmergencyInfo).not.toHaveBeenCalled();
    expect(getEvents).not.toHaveBeenCalled();
    expect(getAdherenceReport).not.toHaveBeenCalled();
    expect(getEventNotesInRange).toHaveBeenCalledTimes(1);
    expect(getCareNotes).not.toHaveBeenCalled();
    expect(lastHtml()).toContain('UNIQUE-VISIT-TEXT');
    expect(lastHtml()).not.toContain('UNIQUE-CARE-TEXT');
  });

  it('N: Daily care notes unticked never reach the document even though notes exist; Vitals unticked: getVitals is never called', async () => {
    await create(request({ sections: { ...NONE, about: true, vitals: false, careNotes: false } }));
    expect(getVitals).not.toHaveBeenCalled();
    expect(lastHtml()).not.toContain('UNIQUE-CARE-TEXT');
    expect(lastHtml()).not.toContain('UNIQUE-VISIT-TEXT');
  });

  it('P: Doses ticked reads the report for the chosen period', async () => {
    await create(request({ period: '7d', sections: { doses: true } }));
    expect(getAdherenceReport).toHaveBeenCalledWith(CIRCLE_ID, '7d');
  });

  it('P: Vitals + both notes ticked read their own endpoints once each', async () => {
    await create(request({ sections: { vitals: true, visitNotes: true, careNotes: true } }));
    expect(getVitals).toHaveBeenCalledTimes(1);
    expect(getEventNotesInRange).toHaveBeenCalledTimes(1);
    expect(getCareNotes).toHaveBeenCalledTimes(1);
    expect(lastHtml()).toContain('UNIQUE-VISIT-TEXT');
    expect(lastHtml()).toContain('UNIQUE-CARE-TEXT');
  });
});

describe('useDoctorReportExport: period windows', () => {
  const today = getDateInTimezone(TZ);

  it('P: the notes window is the last N days to today in the recipient zone', async () => {
    await create(request({ period: '14d', sections: { ...NONE, visitNotes: true, careNotes: true } }));
    expect(getEventNotesInRange).toHaveBeenCalledWith(CIRCLE_ID, {
      from: addDaysToDateString(today, -14),
      to: today,
      event_type: 'appointment',
    });
    expect(getCareNotes).toHaveBeenCalledWith(CIRCLE_ID, { from: addDaysToDateString(today, -14), to: today });
  });

  it('N: "All time" clamps the notes window to 90 days (never a window the endpoint refuses)', async () => {
    await create(request({ period: 'all', sections: { ...NONE, visitNotes: true, careNotes: true } }));
    expect(getEventNotesInRange).toHaveBeenCalledWith(CIRCLE_ID, {
      from: addDaysToDateString(today, -90),
      to: today,
      event_type: 'appointment',
    });
    expect(getCareNotes).toHaveBeenCalledWith(CIRCLE_ID, { from: addDaysToDateString(today, -90), to: today });
  });

  it('N: a 90-day period is not widened past 90 either', async () => {
    await create(request({ period: '90d', sections: { ...NONE, careNotes: true } }));
    expect(vi.mocked(getCareNotes).mock.calls[0][1]).toEqual({ from: addDaysToDateString(today, -90), to: today });
  });

  it('P: Doses + Vitals read the SAME vitals window as Vitals alone: today-N to TODAY, not the report\'s end date', async () => {
    await create(request({ sections: { doses: true, vitals: true } }));
    // The mocked report ends 2026-11-30 and starts 2026-10-31; the vitals window ignores both.
    expect(getVitals).toHaveBeenCalledWith(CIRCLE_ID, { from: addDaysToDateString(today, -30), to: today });
  });

  it('N: Doses ticked does not shrink the vitals window to yesterday (a reading taken today must print)', async () => {
    vi.mocked(getAdherenceReport).mockResolvedValue(report({ end_date: addDaysToDateString(today, -1) }));
    await create(request({ sections: { doses: true, vitals: true } }));
    expect(vi.mocked(getVitals).mock.calls[0][1]).toMatchObject({ to: today });
  });

  it('P: Vitals alone reads today minus N days to today', async () => {
    await create(request({ period: '60d', sections: { ...NONE, vitals: true } }));
    expect(getVitals).toHaveBeenCalledWith(CIRCLE_ID, { from: addDaysToDateString(today, -60), to: today });
  });
});

describe('useDoctorReportExport: the as-needed "period before" request', () => {
  it('P: an as-needed medication and a 7-day period make ONE extra request for 14 days', async () => {
    await create(request({ period: '7d', hasAsNeededMedication: true, sections: { ...NONE, doses: true } }));
    expect(getAdherenceReport).toHaveBeenCalledTimes(2);
    expect(vi.mocked(getAdherenceReport).mock.calls.map((c) => c[1]).sort()).toEqual(['14d', '7d']);
  });

  it('P: 90 days asks for 180 days', async () => {
    await create(request({ period: '90d', hasAsNeededMedication: true, sections: { ...NONE, doses: true } }));
    expect(vi.mocked(getAdherenceReport).mock.calls.map((c) => c[1]).sort()).toEqual(['180d', '90d']);
  });

  it('N: "All time" makes no 2N request', async () => {
    await create(request({ period: 'all', hasAsNeededMedication: true, sections: { ...NONE, doses: true } }));
    expect(getAdherenceReport).toHaveBeenCalledTimes(1);
    expect(getAdherenceReport).toHaveBeenCalledWith(CIRCLE_ID, 'all');
  });

  it('N: no as-needed medication makes no 2N request', async () => {
    await create(request({ period: '30d', hasAsNeededMedication: false, sections: { ...NONE, doses: true } }));
    expect(getAdherenceReport).toHaveBeenCalledTimes(1);
  });

  it('N: Doses unticked makes no 2N request even with an as-needed medication', async () => {
    await create(request({ period: '30d', hasAsNeededMedication: true, sections: { ...NONE, about: true } }));
    expect(getAdherenceReport).not.toHaveBeenCalled();
  });

  it('N: a failing 2N request leaves the column out but still creates the report', async () => {
    vi.mocked(getAdherenceReport).mockImplementation(async (_c, period) => {
      if (period === '60d') throw new Error('boom');
      return report();
    });
    const { outcome } = await create(request({ period: '30d', hasAsNeededMedication: true, sections: { ...NONE, doses: true } }));
    expect(outcome.ok).toBe(true);
    expect(printHtml).toHaveBeenCalledTimes(1);
    // Counted for analytics only (the page's "Left out" line never names it), and no other section is reported.
    expect(Analytics.doctorReportSectionSkipped).toHaveBeenCalledTimes(1);
    expect(Analytics.doctorReportSectionSkipped).toHaveBeenCalledWith('as_needed_prior', 'FETCH_FAILED');
    expect(outcome.skipped).toEqual([]);
  });

  it('N: a successful 2N request reports no skipped section', async () => {
    await create(request({ period: '30d', hasAsNeededMedication: true, sections: { ...NONE, doses: true } }));
    expect(Analytics.doctorReportSectionSkipped).not.toHaveBeenCalled();
  });
});

describe('useDoctorReportExport: file title and analytics', () => {
  it('P: a period section puts the period in the title; About + meds alone does not', async () => {
    await create(request());
    expect(vi.mocked(printHtml).mock.calls[0][0].title).toBe('CircleCare_Health_Summary_Margaret_Alvarez');
    await create(request({ period: '7d', sections: { doses: true } }));
    expect(vi.mocked(printHtml).mock.calls[1][0].title).toBe('CircleCare_Health_Summary_Margaret_Alvarez_7d');
  });

  it('P: doctor_report_created fires once with exactly the section flags, the period, the entry and the mood flag', async () => {
    await create(request({ period: '60d', entry: 'today', sections: { doses: true, careNotes: true } }));
    expect(Analytics.doctorReportCreated).toHaveBeenCalledTimes(1);
    expect(Analytics.doctorReportCreated).toHaveBeenCalledWith(CIRCLE_ID, {
      period: '60d',
      about: true,
      medications: true,
      doses: true,
      vitals: false,
      visitNotes: false,
      careNotes: true,
      hasMoodSummary: true,
      from: 'today',
    });
    expect(Analytics.doctorReportFailed).not.toHaveBeenCalled();
  });

  it('P (C): created reports what PRINTED: a section left out by a failed read is false', async () => {
    vi.mocked(getVitals).mockRejectedValue(new Error('boom'));
    vi.mocked(getEventNotesInRange).mockRejectedValue(new Error('boom'));
    await create(request({ sections: { vitals: true, visitNotes: true, careNotes: true } }));
    expect(vi.mocked(Analytics.doctorReportCreated).mock.calls[0][1]).toMatchObject({
      about: true,
      medications: true,
      vitals: false,
      visitNotes: false,
      careNotes: true,
    });
  });

  it('P (C): a ticked section that printed nothing (no readings, no notes, no scheduled doses) is false', async () => {
    vi.mocked(getVitals).mockResolvedValue([]);
    vi.mocked(getCareNotes).mockResolvedValue({ notes: [], today: '2026-11-30', timezone: TZ } as never);
    vi.mocked(getAdherenceReport).mockResolvedValue(
      report({ summary: { ...report().summary, total_scheduled: 0 } })
    );
    await create(request({ sections: { doses: true, vitals: true, careNotes: true } }));
    expect(vi.mocked(Analytics.doctorReportCreated).mock.calls[0][1]).toMatchObject({
      doses: false,
      vitals: false,
      careNotes: false,
    });
  });

  it('N (C): the as-needed log alone is a valid report and is not one of the counted booleans', async () => {
    await create(request({ hasAsNeededMedication: true, sections: { ...NONE, asNeededLog: true } }));
    expect(printHtml).toHaveBeenCalledTimes(1);
    const flags = vi.mocked(Analytics.doctorReportCreated).mock.calls[0][1];
    expect(flags).toMatchObject({ about: false, medications: false, doses: false, vitals: false });
    expect(JSON.stringify(flags)).not.toMatch(/as_?needed/i);
  });

  it('N: no analytics argument carries the name, a date of birth, a note or the file title', async () => {
    await create(request({ sections: { visitNotes: true, careNotes: true } }));
    const blob = JSON.stringify(vi.mocked(Analytics.doctorReportCreated).mock.calls);
    for (const secret of ['Margaret', 'Alvarez', '1948', 'UNIQUE-', 'CircleCare_Health_Summary']) {
      expect(blob).not.toContain(secret);
    }
  });

  it('P: the as-needed log alone is a period section: the period is in the file name', async () => {
    await create(request({ period: '14d', hasAsNeededMedication: true, sections: { ...NONE, asNeededLog: true } }));
    expect(vi.mocked(printHtml).mock.calls[0][0].title).toBe('CircleCare_Health_Summary_Margaret_Alvarez_14d');
  });

  it('N: no period section (About + meds only) leaves the period out of the file name and the document', async () => {
    await create(request({ period: '14d' }));
    expect(vi.mocked(printHtml).mock.calls[0][0].title).not.toMatch(/_14d$/);
  });

  it('P: "All time" with vitals only: the period line starts at the earliest printed reading', async () => {
    vi.mocked(getVitals).mockResolvedValue([{ ...vitalRow, recorded_at: '2025-03-05T15:00:00.000Z' } as HealthVital]);
    await create(request({ period: 'all', sections: { ...NONE, vitals: true } }));
    // The template joins dates with non-breaking spaces.
    expect(lastHtml()).toMatch(/Health summary<\/b> &middot; Mar\s5,\s2025\sto\s/);
  });

  it('P: the signed-in user is "Prepared by"', async () => {
    useAuthStore.setState({ user: { id: 'u', email: 'x@y.z', first_name: 'Zed', last_name: 'Quill' } as never });
    await create(request());
    expect(lastHtml()).toContain('Zed Quill');
  });
});

describe('useDoctorReportExport: failure paths', () => {
  it('N: the medication window fails -> no document, a toast, doctor_report_failed (fetch / FETCH_FAILED), no created event', async () => {
    vi.mocked(getEvents).mockRejectedValue(new Error('network'));
    const { outcome } = await create(request());
    expect(outcome).toEqual({ ok: false, skipped: [] });
    expect(printHtml).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('Failed to generate report. Please try again.', 'error');
    expect(Analytics.doctorReportFailed).toHaveBeenCalledWith({ stage: 'fetch', code: 'FETCH_FAILED' });
    expect(Analytics.doctorReportCreated).not.toHaveBeenCalled();
  });

  it('N: the adherence report fails -> no partial document, stage fetch', async () => {
    vi.mocked(getAdherenceReport).mockRejectedValue(new Error('network'));
    const { outcome } = await create(request({ sections: { doses: true } }));
    expect(outcome.ok).toBe(false);
    expect(printHtml).not.toHaveBeenCalled();
    expect(Analytics.doctorReportFailed).toHaveBeenCalledWith({ stage: 'fetch', code: 'FETCH_FAILED' });
  });

  it('N (B8): a circle without a recipient time zone creates nothing: no America/New_York default, no later reads', async () => {
    vi.mocked(getCircleDetail).mockResolvedValue({ ...circle, care_recipient_timezone: null as never });
    const { outcome } = await create(request({ sections: { doses: true, vitals: true } }));
    expect(outcome).toEqual({ ok: false, skipped: [] });
    expect(printHtml).not.toHaveBeenCalled();
    expect(getEmergencyInfo).not.toHaveBeenCalled();
    expect(getEvents).not.toHaveBeenCalled();
    expect(getAdherenceReport).not.toHaveBeenCalled();
    expect(getVitals).not.toHaveBeenCalled();
    expect(Analytics.doctorReportFailed).toHaveBeenCalledWith({ stage: 'fetch', code: 'NO_TIMEZONE' });
    expect(Analytics.doctorReportCreated).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it('P (B8): with a resolved zone the same request creates', async () => {
    const { outcome } = await create(request({ sections: { doses: true, vitals: true } }));
    expect(outcome.ok).toBe(true);
  });

  it('N: the circle detail fails -> nothing else is requested and nothing is printed', async () => {
    vi.mocked(getCircleDetail).mockRejectedValue(new Error('network'));
    const { outcome } = await create(request());
    expect(outcome.ok).toBe(false);
    expect(getEmergencyInfo).not.toHaveBeenCalled();
    expect(getEvents).not.toHaveBeenCalled();
    expect(printHtml).not.toHaveBeenCalled();
  });

  it('P: Vitals rejecting still creates the report, says so in `skipped`, and fires doctor_report_section_skipped', async () => {
    vi.mocked(getVitals).mockRejectedValue(new Error('boom'));
    const { outcome } = await create(request({ sections: { vitals: true } }));
    expect(outcome).toEqual({ ok: true, skipped: ['vitals'] });
    expect(printHtml).toHaveBeenCalledTimes(1);
    expect(Analytics.doctorReportSectionSkipped).toHaveBeenCalledWith('vitals', 'FETCH_FAILED');
    expect(Analytics.doctorReportCreated).toHaveBeenCalledTimes(1);
    expect(showToast).not.toHaveBeenCalled();
  });

  it('P: a failing notes read leaves that section out and names it; the other notes section still prints', async () => {
    vi.mocked(getEventNotesInRange).mockRejectedValue(new Error('boom'));
    const { outcome } = await create(request({ sections: { visitNotes: true, careNotes: true } }));
    expect(outcome.skipped).toEqual(['visit_notes']);
    expect(Analytics.doctorReportSectionSkipped).toHaveBeenCalledWith('visit_notes', 'FETCH_FAILED');
    expect(lastHtml()).toContain('UNIQUE-CARE-TEXT');
    expect(lastHtml()).not.toContain('UNIQUE-VISIT-TEXT');
  });

  it('P: a failing day-ratings read is reported as day_ratings and the document still prints (and has no mood summary)', async () => {
    vi.mocked(getCareNotes).mockRejectedValue(new Error('boom'));
    const { outcome } = await create(request({ sections: { doses: true } }));
    expect(outcome).toEqual({ ok: true, skipped: ['day_ratings'] });
    expect(vi.mocked(Analytics.doctorReportCreated).mock.calls[0][1]).toMatchObject({ hasMoodSummary: false });
  });

  it('N: a print timeout is stage timeout with the PrintError code, a toast, ok false', async () => {
    vi.mocked(printHtml).mockRejectedValue(new PrintError('PRINT_TIMEOUT'));
    const { outcome } = await create(request());
    expect(outcome.ok).toBe(false);
    expect(Analytics.doctorReportFailed).toHaveBeenCalledWith({ stage: 'timeout', code: 'PRINT_TIMEOUT' });
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(Analytics.doctorReportCreated).not.toHaveBeenCalled();
  });

  it('N: the toast and the event never carry the error message or the recipient name', async () => {
    vi.mocked(printHtml).mockRejectedValue(new Error('print failed for Margaret Alvarez at /circles/circle-1'));
    await create(request());
    expect(JSON.stringify(vi.mocked(Analytics.doctorReportFailed).mock.calls)).not.toMatch(/Margaret|circle-1/);
    expect(JSON.stringify(showToast.mock.calls)).not.toMatch(/Margaret|circle-1/);
  });
});

describe('useDoctorReportExport: guards', () => {
  it('N: double activation in one tick creates ONE document', async () => {
    let release!: () => void;
    vi.mocked(printHtml).mockImplementation(() => new Promise<void>((r) => (release = r)));
    const { result } = renderHook(() => useDoctorReportExport(CIRCLE_ID));
    let first!: Promise<unknown>;
    let second!: Promise<unknown>;
    await act(async () => {
      first = result.current.createReport(request());
      second = result.current.createReport(request());
      await vi.waitFor(() => expect(printHtml).toHaveBeenCalled());
    });
    expect(await second).toEqual({ ok: false, skipped: [] });
    expect(result.current.isCreating).toBe(true);
    await act(async () => {
      release();
      await first;
    });
    expect(printHtml).toHaveBeenCalledTimes(1);
    expect(Analytics.doctorReportCreated).toHaveBeenCalledTimes(1);
    expect(result.current.isCreating).toBe(false);
  });

  it('N: a page that unmounted (left, or switched circle) while loading never prints over wherever the user is', async () => {
    let release!: () => void;
    vi.mocked(getEvents).mockImplementation(() => new Promise((r) => (release = () => r([]))));
    const { result, unmount } = renderHook(() => useDoctorReportExport(CIRCLE_ID));
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = result.current.createReport(request());
      await vi.waitFor(() => expect(getEvents).toHaveBeenCalled());
    });
    unmount();
    release();
    expect(await pending).toEqual({ ok: false, skipped: [] });
    expect(printHtml).not.toHaveBeenCalled();
    expect(Analytics.doctorReportCreated).not.toHaveBeenCalled();
  });

  it('P: the last-visit cell reads the newest past visit across doctors with visits (and skips doctors with none)', async () => {
    vi.mocked(getProviders).mockResolvedValue([
      { id: 'p1', name: 'Dr. Chen', visit_count: 2 },
      { id: 'p2', name: 'Dr. Patel', visit_count: 0 },
    ] as never);
    vi.mocked(getProviderVisits).mockResolvedValue({ visits: [{ scheduled_date: '2026-11-05' }] } as never);
    await create(request());
    expect(getProviderVisits).toHaveBeenCalledTimes(1);
    expect(getProviderVisits).toHaveBeenCalledWith(CIRCLE_ID, 'p1', { limit: 1 });
  });

  it('N: Emergency-info-only entry (no About) never asks for doctors or visits', async () => {
    await create(request({ sections: { ...NONE, medications: true } }));
    expect(getProviders).not.toHaveBeenCalled();
    expect(getProviderVisits).not.toHaveBeenCalled();
  });
});
