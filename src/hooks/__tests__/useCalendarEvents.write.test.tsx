import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

// Mock the api module's WRITE functions only (keep the rest — types — intact).
// The hooks call these named exports; controlling them lets us assert the exact
// endpoint args and drive success/rejection.
vi.mock('@/api/calendarEvents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/calendarEvents')>();
  return {
    ...actual,
    createEvent: vi.fn(),
    updateEvent: vi.fn(),
    deleteEvent: vi.fn(),
    completeEvent: vi.fn(),
    setMedicationStatus: vi.fn(),
  };
});

// Deterministic translations so error toasts assert on a stable key string.
// `initReactI18next` is stubbed because the `@/i18n` singleton (now pulled in
// transitively via the calendar dateMath formatters) registers it via i18n.use().
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const showToast = vi.fn();
vi.mock('@/components/ui', () => ({
  useToast: () => ({ showToast }),
}));

// PK18: an event write refused on a lapsed circle gets the LAPSED wording
// (promptLapsed), never the "not included in the free plan" gate (promptUpgrade).
const promptUpgrade = vi.fn();
const promptLapsed = vi.fn();
vi.mock('@/hooks/usePremiumGate', () => ({
  usePremiumGate: () => ({ promptUpgrade, promptLapsed }),
}));

import {
  createEvent,
  updateEvent,
  deleteEvent,
  completeEvent,
  type CalendarEvent,
} from '@/api/calendarEvents';
import { queryKeys } from '@/lib/queryKeys';
import { Analytics } from '@/lib/analytics';
import {
  useCreateEvent,
  useUpdateEvent,
  useDeleteEvent,
  useCompleteEvent,
} from '@/hooks/useCalendarEvents';

const CIRCLE_ID = 'circle-1';
const EVENT_ID = 'event-1';

const mockCreate = vi.mocked(createEvent);
const mockUpdate = vi.mocked(updateEvent);
const mockDelete = vi.mocked(deleteEvent);
const mockComplete = vi.mocked(completeEvent);

function makeEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: EVENT_ID,
    circle_id: CIRCLE_ID,
    event_type: 'appointment',
    title: 'Checkup',
    scheduled_date: '2026-07-01',
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    ...overrides,
  };
}

/** Fresh QueryClient + provider per test, with a spy on invalidateQueries. */
function setup() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, invalidateSpy, wrapper };
}

type InvalidateArg = Parameters<QueryClient['invalidateQueries']>[0];

/** Was invalidateQueries called with this exact queryKey (deep-equal)? */
function invalidatedWith(
  invalidateSpy: { mock: { calls: [InvalidateArg?, ...unknown[]][] } },
  key: readonly unknown[]
) {
  return invalidateSpy.mock.calls.some(
    (call) => JSON.stringify(call[0]?.queryKey) === JSON.stringify(key)
  );
}

const PERMISSION_ENVELOPE = {
  success: false,
  error: { code: 'VIEW_ONLY', message: 'no edit' },
};
const SUBSCRIPTION_ENVELOPE = {
  success: false,
  error: { code: 'SUBSCRIPTION_REQUIRED', message: 'upgrade' },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('useCreateEvent', () => {
  it('POSTs the event body and invalidates the right keys on success', async () => {
    const { invalidateSpy, wrapper } = setup();
    mockCreate.mockResolvedValue(makeEvent());

    const { result } = renderHook(() => useCreateEvent(CIRCLE_ID), { wrapper });
    const body = { event_type: 'task' as const, title: 'Pick up Rx', scheduled_date: '2026-07-02' };
    result.current.mutate(body);

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockCreate).toHaveBeenCalledWith(CIRCLE_ID, body);

    expect(invalidatedWith(invalidateSpy, queryKeys.calendarEvents(CIRCLE_ID))).toBe(true);
    expect(invalidatedWith(invalidateSpy, ['calendarEvent', CIRCLE_ID])).toBe(true);
    expect(invalidatedWith(invalidateSpy, queryKeys.tasks(CIRCLE_ID))).toBe(true);
    expect(invalidatedWith(invalidateSpy, queryKeys.activityFeed(CIRCLE_ID))).toBe(true);
  });

  it('surfaces a 403 via the apiErrors helper (permission toast + refetch circles)', async () => {
    const { invalidateSpy, wrapper } = setup();
    mockCreate.mockRejectedValue(PERMISSION_ENVELOPE);

    const { result } = renderHook(() => useCreateEvent(CIRCLE_ID), { wrapper });
    result.current.mutate({ event_type: 'task', title: 'x', scheduled_date: '2026-07-02' });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(showToast).toHaveBeenCalledWith('errors.permissionDenied', 'error');
    expect(invalidatedWith(invalidateSpy, queryKeys.circles)).toBe(true);
  });

  it('a lapsed-circle refusal gets the lapsed wording for THIS circle, never the free-plan gate (PK18)', async () => {
    const { wrapper } = setup();
    mockCreate.mockRejectedValue(SUBSCRIPTION_ENVELOPE);

    const { result } = renderHook(() => useCreateEvent(CIRCLE_ID), { wrapper });
    result.current.mutate({ event_type: 'task', title: 'x', scheduled_date: '2026-07-02' });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(promptLapsed).toHaveBeenCalledWith(CIRCLE_ID);
    expect(promptUpgrade).not.toHaveBeenCalled();
  });

  // Error visibility (mobile parity): every failed event write is counted as
  // `error_occurred` with a CLOSED-SET `code` — never the toast copy, never the
  // rejection's message — on every branch of the shared onError.
  it.each([
    ['permission', PERMISSION_ENVELOPE, 'VIEW_ONLY'],
    ['subscription', SUBSCRIPTION_ENVELOPE, 'SUBSCRIPTION_REQUIRED'],
    ['generic', { success: false, error: { code: 'CONFLICT', message: 'pat@example.com' } }, 'CONFLICT'],
    ['message-only', { message: 'saving for pat@example.com failed' }, 'unknown_error'],
  ])('reports error_occurred with a bounded code on the %s branch', async (_label, rejection, code) => {
    const errorOccurred = vi.spyOn(Analytics, 'errorOccurred').mockImplementation(() => {});
    const { wrapper } = setup();
    mockCreate.mockRejectedValue(rejection);

    const { result } = renderHook(() => useCreateEvent(CIRCLE_ID), { wrapper });
    result.current.mutate({ event_type: 'task', title: 'x', scheduled_date: '2026-07-02' });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(errorOccurred).toHaveBeenCalledTimes(1);
    expect(errorOccurred).toHaveBeenCalledWith(
      'calendar_events',
      'calendar_events_create_failed',
      expect.objectContaining({
        circle_id: CIRCLE_ID,
        code,
        source: 'calendar_events',
        action: 'create',
        error_kind: expect.any(String),
        fatal: false,
      })
    );
    expect(JSON.stringify(errorOccurred.mock.calls[0])).not.toContain('@');
    errorOccurred.mockRestore();
  });
});

describe('useUpdateEvent', () => {
  it('PATCHes the parent-series eventId with a partial body and invalidates', async () => {
    const { invalidateSpy, wrapper } = setup();
    mockUpdate.mockResolvedValue(makeEvent());

    const { result } = renderHook(() => useUpdateEvent(CIRCLE_ID), { wrapper });
    // Caller passes parent series id (parent_event_id || id) — plain PATCH, no scope.
    result.current.mutate({ eventId: 'parent-1', data: { title: 'New title' } });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockUpdate).toHaveBeenCalledWith(CIRCLE_ID, 'parent-1', { title: 'New title' });

    // Review fix 2026-12-02: EVERY per-event read of the circle (the key prefix), since the server also
    // changes the series linked to this one; a linked time cached under its own id would PATCH the old name back.
    expect(invalidatedWith(invalidateSpy, ['calendarEvent', CIRCLE_ID])).toBe(true);
    expect(invalidatedWith(invalidateSpy, queryKeys.calendarEvents(CIRCLE_ID))).toBe(true);
  });

  it('P a linked sibling cached under its OWN id goes stale after the update; N another circle\'s event does not', async () => {
    const { wrapper, queryClient } = setup();
    mockUpdate.mockResolvedValue(makeEvent());
    queryClient.setQueryData(queryKeys.calendarEvent(CIRCLE_ID, 'sibling-2'), makeEvent({ id: 'sibling-2' }));
    queryClient.setQueryData(queryKeys.calendarEvent('other-circle', 'x-1'), makeEvent({ id: 'x-1' }));

    const { result } = renderHook(() => useUpdateEvent(CIRCLE_ID), { wrapper });
    result.current.mutate({ eventId: 'parent-1', data: { medication_name: 'Renamed' } });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    const stale = (key: readonly unknown[]) => queryClient.getQueryState(key)?.isInvalidated;
    expect(stale(queryKeys.calendarEvent(CIRCLE_ID, 'sibling-2'))).toBe(true);
    expect(stale(queryKeys.calendarEvent('other-circle', 'x-1'))).toBe(false);
  });
});

describe('useDeleteEvent', () => {
  it('passes deleteScope + scheduledDate through for a scoped (recurring) delete', async () => {
    const { invalidateSpy, wrapper } = setup();
    mockDelete.mockResolvedValue({ historyKept: false, keptPastDays: false });

    const { result } = renderHook(() => useDeleteEvent(CIRCLE_ID), { wrapper });
    result.current.mutate({
      eventId: 'parent-1',
      deleteScope: 'future',
      scheduledDate: '2026-07-05',
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockDelete).toHaveBeenCalledWith(CIRCLE_ID, 'parent-1', {
      deleteScope: 'future',
      scheduledDate: '2026-07-05',
    });
    expect(invalidatedWith(invalidateSpy, queryKeys.calendarEvents(CIRCLE_ID))).toBe(true);
    expect(invalidatedWith(invalidateSpy, queryKeys.activityFeed(CIRCLE_ID))).toBe(true);
  });

  it('passes no scope params for a non-recurring delete', async () => {
    const { wrapper } = setup();
    mockDelete.mockResolvedValue({ historyKept: false, keptPastDays: false });

    const { result } = renderHook(() => useDeleteEvent(CIRCLE_ID), { wrapper });
    result.current.mutate({ eventId: EVENT_ID });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockDelete).toHaveBeenCalledWith(CIRCLE_ID, EVENT_ID, {
      deleteScope: undefined,
      scheduledDate: undefined,
    });
  });
});

describe('useCompleteEvent', () => {
  it('POSTs to the complete endpoint and invalidates tasks + calendar', async () => {
    const { invalidateSpy, wrapper } = setup();
    mockComplete.mockResolvedValue(makeEvent({ completed_at: '2026-07-01T10:00:00Z' }));

    const { result } = renderHook(() => useCompleteEvent(CIRCLE_ID), { wrapper });
    result.current.mutate({ eventId: EVENT_ID });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    // No occurrence date reaches the api layer, so it sends no body — the
    // request every shipped client makes.
    expect(mockComplete).toHaveBeenCalledWith(CIRCLE_ID, EVENT_ID, undefined);
    expect(invalidatedWith(invalidateSpy, queryKeys.tasks(CIRCLE_ID))).toBe(true);
    expect(invalidatedWith(invalidateSpy, ['calendarEvent', CIRCLE_ID])).toBe(true);
  });

  // WHICH OCCURRENCE. A recurring series is addressed by its ROOT, so the date
  // is the only thing that tells the server which day was completed.
  it('forwards scheduledDate, and invalidates the TARGET (root) id', async () => {
    const { invalidateSpy, wrapper } = setup();
    mockComplete.mockResolvedValue(makeEvent({ completed_at: '2026-08-06T10:00:00Z' }));

    const { result } = renderHook(() => useCompleteEvent(CIRCLE_ID), { wrapper });
    result.current.mutate({ eventId: 'parent-1', scheduledDate: '2026-08-06' });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockComplete).toHaveBeenCalledWith(CIRCLE_ID, 'parent-1', '2026-08-06');
    // The invalidation follows the id that was POSTed, not the response row.
    expect(invalidatedWith(invalidateSpy, ['calendarEvent', CIRCLE_ID])).toBe(
      true
    );
  });

  it('surfaces a non-permission error with the saveFailed toast', async () => {
    const { invalidateSpy, wrapper } = setup();
    mockComplete.mockRejectedValue({ success: false, error: { code: 'CONFLICT' } });

    const { result } = renderHook(() => useCompleteEvent(CIRCLE_ID), { wrapper });
    result.current.mutate({ eventId: EVENT_ID });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(showToast).toHaveBeenCalledWith('errors.saveFailed', 'error');
    expect(invalidatedWith(invalidateSpy, queryKeys.calendarEvents(CIRCLE_ID))).toBe(true);
  });
});

describe('useCompleteEvent — stale-snapshot rejections get their own copy', () => {
  it('INVALID_OCCURRENCE_DATE says the day is no longer part of the series, and refetches', async () => {
    const { invalidateSpy, wrapper } = setup();
    mockComplete.mockRejectedValue({
      success: false,
      error: { code: 'INVALID_OCCURRENCE_DATE', message: 'not an occurrence' },
    });

    const { result } = renderHook(() => useCompleteEvent(CIRCLE_ID), { wrapper });
    result.current.mutate({ eventId: 'parent-1', scheduledDate: '2026-08-06' });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(showToast).toHaveBeenCalledWith('errors.invalidOccurrenceDate', 'error');
    expect(showToast).not.toHaveBeenCalledWith('errors.saveFailed', 'error');
    expect(invalidatedWith(invalidateSpy, queryKeys.calendarEvents(CIRCLE_ID))).toBe(true);
    expect(invalidatedWith(invalidateSpy, queryKeys.tasks(CIRCLE_ID))).toBe(true);
  });

  it('NOT_FOUND says the event is gone, and refetches', async () => {
    const { invalidateSpy, wrapper } = setup();
    mockComplete.mockRejectedValue({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Event not found' },
    });

    const { result } = renderHook(() => useCompleteEvent(CIRCLE_ID), { wrapper });
    result.current.mutate({ eventId: EVENT_ID });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(showToast).toHaveBeenCalledWith('errors.eventNotFound', 'error');
    expect(showToast).not.toHaveBeenCalledWith('errors.saveFailed', 'error');
    expect(invalidatedWith(invalidateSpy, queryKeys.calendarEvents(CIRCLE_ID))).toBe(true);
    // P12: the Tasks page / Open tasks card read `tasks` — a task deleted
    // elsewhere must leave those lists too, not only the calendar.
    expect(invalidatedWith(invalidateSpy, queryKeys.tasks(CIRCLE_ID))).toBe(true);
  });

  it('an unrecognised code still lands on the generic retry copy', async () => {
    // The new branches must be code-specific, not a widened "any 4xx" bucket.
    const { wrapper } = setup();
    mockComplete.mockRejectedValue({ success: false, error: { code: 'SOMETHING_NEW' } });

    const { result } = renderHook(() => useCompleteEvent(CIRCLE_ID), { wrapper });
    result.current.mutate({ eventId: EVENT_ID });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(showToast).toHaveBeenCalledWith('errors.saveFailed', 'error');
  });
});

// ────────────────────────────────────────────────────────────────────────────
// RECURRENCE_DAYS_EXCLUDE_START (400, PATCH) — a day set that leaves out the
// series' start weekday (docs/plans/weekly-days-of-week.md). The event form
// locks that chip, so it should be unreachable; if it is reached anyway the
// caregiver gets the rule it broke, never "try again" copy that cannot work.
// ────────────────────────────────────────────────────────────────────────────
describe('useUpdateEvent — RECURRENCE_DAYS_EXCLUDE_START', () => {
  it('says the start day must stay selected, not the generic retry copy', async () => {
    const { invalidateSpy, wrapper } = setup();
    mockUpdate.mockRejectedValue({
      success: false,
      error: {
        code: 'RECURRENCE_DAYS_EXCLUDE_START',
        message: "The start date's weekday must stay selected",
      },
    });

    const { result } = renderHook(() => useUpdateEvent(CIRCLE_ID), { wrapper });
    result.current.mutate({
      eventId: 'parent-1',
      data: { recurrence_rule: 'weekly', recurrence_days: [3, 5] },
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(showToast).toHaveBeenCalledWith('errors.recurrenceDaysExcludeStart', 'error');
    expect(showToast).not.toHaveBeenCalledWith('errors.saveFailed', 'error');
    expect(invalidatedWith(invalidateSpy, queryKeys.calendarEvents(CIRCLE_ID))).toBe(true);
  });
});
