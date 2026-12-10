import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Medication lifecycle events after the link rule (owner decision 2026-12-02):
// delete / discontinue / reactivate carry the SERVER's `series_count` and a
// `multi_time` boolean. Counts, booleans and closed enums only: never a name,
// a dose or a clock time. Same property names as mobile.

const capture = vi.fn();
vi.mock('posthog-js', () => ({
  default: {
    init: vi.fn(),
    register: vi.fn(),
    capture,
    identify: vi.fn(),
    reset: vi.fn(),
    opt_out_capturing: vi.fn(),
    opt_in_capturing: vi.fn(),
    captureException: vi.fn(),
  },
}));

async function load() {
  vi.resetModules();
  vi.doMock('@/lib/env', () => ({
    env: {
      VITE_SUPABASE_URL: 'https://test.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'anon',
      VITE_API_URL: 'http://localhost:3000',
      VITE_POSTHOG_KEY: 'phc_test',
    },
  }));
  const posthogModule = await import('posthog-js');
  const loader = await import('@/lib/posthogLoader');
  loader.__primePosthogForTests(posthogModule.default);
  return (await import('@/lib/analytics')).Analytics;
}

/** The properties of the one captured event named `event`. */
function propsOf(event: string): Record<string, unknown> {
  const calls = capture.mock.calls.filter((c) => c[0] === event);
  expect(calls).toHaveLength(1);
  return calls[0][1] as Record<string, unknown>;
}

beforeEach(() => {
  capture.mockClear();
});
afterEach(() => {
  vi.doUnmock('@/lib/env');
});

describe('medication_deleted', () => {
  it('POSITIVE a whole-medication delete of three linked times: scope medication, series_count 3, multi_time true', async () => {
    const Analytics = await load();
    Analytics.medicationDeleted('circle-1', {
      surface: 'meds_tab',
      scope: 'medication',
      historyKept: true,
      seriesCount: 3,
    });
    expect(propsOf('medication_deleted')).toMatchObject({
      surface: 'meds_tab',
      scope: 'medication',
      history_kept: true,
      series_count: 3,
      multi_time: true,
    });
  });

  it('NEGATIVE a stand-alone medication: series_count 1, multi_time false', async () => {
    const Analytics = await load();
    Analytics.medicationDeleted('circle-1', { surface: 'meds_tab', scope: 'medication', seriesCount: 1 });
    expect(propsOf('medication_deleted')).toMatchObject({ series_count: 1, multi_time: false });
  });

  it('NEGATIVE no server count (older backend, single-dose delete): neither property is sent', async () => {
    const Analytics = await load();
    Analytics.medicationDeleted('circle-1', { surface: 'calendar', scope: 'single' });
    const props = propsOf('medication_deleted');
    expect(props).not.toHaveProperty('series_count');
    expect(props).not.toHaveProperty('multi_time');
  });
});

describe('1.4.6 delete-keep events', () => {
  it('POSITIVE medication_deleted carries kept_past_days as a boolean', async () => {
    const Analytics = await load();
    Analytics.medicationDeleted('circle-1', { surface: 'calendar', scope: 'series', keptPastDays: true });
    expect(propsOf('medication_deleted')).toMatchObject({ kept_past_days: true });
  });

  it('POSITIVE answered without keeping: kept_past_days is false', async () => {
    const Analytics = await load();
    Analytics.medicationDeleted('circle-1', { surface: 'calendar', scope: 'series', keptPastDays: false });
    expect(propsOf('medication_deleted')).toMatchObject({ kept_past_days: false });
  });

  it('NEGATIVE no server answer: kept_past_days is not sent at all', async () => {
    const Analytics = await load();
    Analytics.medicationDeleted('circle-1', { surface: 'calendar', scope: 'single' });
    expect(propsOf('medication_deleted')).not.toHaveProperty('kept_past_days');
  });

  it('POSITIVE appointment_deleted: scope enum, booleans and a count only', async () => {
    const Analytics = await load();
    Analytics.appointmentDeleted({ scope: 'future', hadNotes: true, noteCount: 3, warningShown: true });
    expect(propsOf('appointment_deleted')).toEqual({
      scope: 'future',
      had_notes: true,
      note_count: 3,
      warning_shown: true,
    });
  });

  it('NEGATIVE no circle id, no free text, a bad count is clamped', async () => {
    const Analytics = await load();
    Analytics.appointmentDeleted({ scope: 'one_off', hadNotes: false, noteCount: -2, warningShown: false });
    const props = propsOf('appointment_deleted');
    expect(props).not.toHaveProperty('circle_id');
    expect(props.note_count).toBe(0);
    Analytics.deletedMedicationPastDoseOpened({ status: 'taken' });
    expect(propsOf('deleted_medication_past_dose_opened')).toEqual({ status: 'taken' });
    Analytics.appointmentDeleteWarningCancelled({ repeating: true });
    expect(propsOf('appointment_delete_warning_cancelled')).toEqual({ repeating: true });
  });
});

describe('medication_discontinued / medication_reactivated', () => {
  it('POSITIVE discontinue of three linked times: series_count 3, multi_time true', async () => {
    const Analytics = await load();
    Analytics.medicationDiscontinued('circle-1', {
      surface: 'meds_tab',
      seriesCount: 3,
      daysActive: 12,
      hadConfirmations: true,
    });
    expect(propsOf('medication_discontinued')).toMatchObject({
      series_count: 3,
      multi_time: true,
      days_active: 12,
      had_confirmations: true,
    });
  });

  it('NEGATIVE discontinue of a stand-alone medication: multi_time false', async () => {
    const Analytics = await load();
    Analytics.medicationDiscontinued('circle-1', {
      surface: 'calendar',
      seriesCount: 1,
      daysActive: 0,
      hadConfirmations: false,
    });
    expect(propsOf('medication_discontinued')).toMatchObject({ series_count: 1, multi_time: false });
  });

  it('POSITIVE reactivate: series_count and multi_time', async () => {
    const Analytics = await load();
    Analytics.medicationReactivated('circle-1', { surface: 'meds_tab', seriesCount: 2 });
    expect(propsOf('medication_reactivated')).toMatchObject({ series_count: 2, multi_time: true });
  });

  it('NEGATIVE reactivate with an unknown count (old backend, 0): multi_time false', async () => {
    const Analytics = await load();
    Analytics.medicationReactivated('circle-1', { surface: 'meds_tab', seriesCount: 0 });
    expect(propsOf('medication_reactivated')).toMatchObject({ series_count: 0, multi_time: false });
  });
});

describe('medication_link_recovery', () => {
  it('carries ONE boolean and nothing else of ours', async () => {
    const Analytics = await load();
    Analytics.medicationLinkRecovery({ recovered: false });
    expect(propsOf('medication_link_recovery').recovered).toBe(false);
  });

  it('every lifecycle property is a number, a boolean or a closed enum (no free text)', async () => {
    const Analytics = await load();
    Analytics.medicationDeleted('circle-1', { surface: 'meds_tab', scope: 'medication', seriesCount: 3 });
    const { surface, scope, series_count, multi_time } = propsOf('medication_deleted');
    expect(['calendar', 'meds_tab', 'care_profile']).toContain(surface);
    expect(['single', 'future', 'series', 'medication']).toContain(scope);
    expect(typeof series_count).toBe('number');
    expect(typeof multi_time).toBe('boolean');
  });
});
