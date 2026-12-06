import { apiClient } from '@/lib/api';
import { EVENT_FIELD_LIMITS } from '@/constants/eventFieldLimits';
import {
  createEvent,
  updateEvent,
  deleteEvent,
  completeEvent,
  eventFormSchema,
  getSeriesRoot,
  getEvents,
  getDeleteImpact,
  type CreateEventRequest,
} from '@/api/calendarEvents';

// `@/lib/api` is mocked globally in src/test/setup.ts — apiClient.{post,patch,delete}
// are vi.fn()s. The response interceptor (unwrapping the envelope) is bypassed,
// so we resolve each mock with the already-unwrapped `{ success, data }` shape.
const mockPost = vi.mocked(apiClient.post);
const mockPatch = vi.mocked(apiClient.patch);
const mockDelete = vi.mocked(apiClient.delete);
const mockGet = vi.mocked(apiClient.get);

const CIRCLE_ID = 'circle-1';
const EVENT_ID = 'event-1';
const event = { id: EVENT_ID, circle_id: CIRCLE_ID };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('createEvent', () => {
  it('POSTs to /circles/:cid/events with the body and returns the event', async () => {
    mockPost.mockResolvedValue({ success: true, data: { event } } as never);
    const body: CreateEventRequest = {
      event_type: 'medication',
      title: 'Aspirin',
      scheduled_date: '2026-07-01',
      scheduled_time: '08:00',
    };
    const result = await createEvent(CIRCLE_ID, body);
    expect(mockPost).toHaveBeenCalledWith(`/circles/${CIRCLE_ID}/events`, body);
    expect(result).toEqual(event);
  });
});

describe('updateEvent', () => {
  it('PATCHes /circles/:cid/events/:eid with a partial body', async () => {
    mockPatch.mockResolvedValue({ success: true, data: { event } } as never);
    await updateEvent(CIRCLE_ID, 'parent-1', { title: 'Renamed' });
    expect(mockPatch).toHaveBeenCalledWith(`/circles/${CIRCLE_ID}/events/parent-1`, {
      title: 'Renamed',
    });
  });
});

describe('getSeriesRoot', () => {
  // `?eventId=` deep links hand this function an id from a URL anyone can write,
  // already DECODED by URLSearchParams. It must stay one path segment.
  it('encodes an attacker-shaped id into ONE path segment (no path/query rebuild)', async () => {
    mockGet.mockResolvedValue({
      success: true,
      data: { event: { id: 'x', scheduled_date: '2026-06-15' } },
    } as never);
    await getSeriesRoot(CIRCLE_ID, 'x/notes?circle_id=other#frag');
    expect(mockGet).toHaveBeenCalledWith(
      `/circles/${CIRCLE_ID}/events/x%2Fnotes%3Fcircle_id%3Dother%23frag`
    );
  });

  it('keeps the schedule AND the series content, never the signed photo URL', async () => {
    mockGet.mockResolvedValue({
      success: true,
      data: {
        event: {
          id: 'root-1',
          circle_id: CIRCLE_ID,
          event_type: 'task',
          title: 'Water the plants',
          description: null,
          location: 'Home',
          assigned_to: 'u-1',
          scheduled_date: '2026-06-15',
          scheduled_time: '09:00:00',
          duration_minutes: null,
          recurrence_rule: 'daily',
          recurrence_days: null,
          recurrence_end_date: null,
          notifications_enabled: true,
          reminder_at_due: true,
          reminder_24h: false,
          reminder_1h: true,
          reminder_30m: false,
          reminder_15m: false,
          medication_photo_url: 'https://signed.example/photo?token=secret',
          completed_at: '2026-06-15T12:00:00Z',
        },
      },
    } as never);

    const root = await getSeriesRoot(CIRCLE_ID, 'root-1');
    expect(mockGet).toHaveBeenCalledWith(`/circles/${CIRCLE_ID}/events/root-1`);
    expect(root).toMatchObject({
      id: 'root-1',
      title: 'Water the plants',
      description: null,
      location: 'Home',
      assigned_to: 'u-1',
      scheduled_time: '09:00:00',
      recurrence_rule: 'daily',
      reminder_1h: true,
    });
    expect(root).not.toHaveProperty('medication_photo_url');
    expect(root).not.toHaveProperty('completed_at');
  });
});

describe('getSeriesRoot schedule_anchor_date', () => {
  const reply = (extra: Record<string, unknown>) =>
    mockGet.mockResolvedValue({
      success: true,
      data: { event: { id: 'root-1', scheduled_date: '2026-06-15', ...extra } },
    } as never);

  it('P: copies the key when the server sent it', async () => {
    reply({ schedule_anchor_date: '2026-06-10' });
    expect(await getSeriesRoot(CIRCLE_ID, 'root-1')).toMatchObject({ schedule_anchor_date: '2026-06-10' });
  });

  it('N: an untouched medication (no key, or null) carries no key at all', async () => {
    reply({});
    expect(await getSeriesRoot(CIRCLE_ID, 'root-1')).not.toHaveProperty('schedule_anchor_date');
    reply({ schedule_anchor_date: null });
    expect(await getSeriesRoot(CIRCLE_ID, 'root-1')).not.toHaveProperty('schedule_anchor_date');
  });
});

describe('deleteEvent', () => {
  it('DELETEs with no query params when no scope is given', async () => {
    mockDelete.mockResolvedValue({ success: true } as never);
    await deleteEvent(CIRCLE_ID, EVENT_ID);
    expect(mockDelete).toHaveBeenCalledWith(`/circles/${CIRCLE_ID}/events/${EVENT_ID}`);
  });

  it('DELETEs with deleteScope + scheduledDate query params for scoped deletes', async () => {
    mockDelete.mockResolvedValue({ success: true } as never);
    await deleteEvent(CIRCLE_ID, 'parent-1', {
      deleteScope: 'single',
      scheduledDate: '2026-07-05',
    });
    expect(mockDelete).toHaveBeenCalledWith(
      `/circles/${CIRCLE_ID}/events/parent-1?deleteScope=single&scheduledDate=2026-07-05`
    );
  });

  // PK3: whole-medication delete that kept recorded doses answers data.history_kept.
  it('reports historyKept from data.history_kept (false when absent: old server, hard delete)', async () => {
    mockDelete.mockResolvedValueOnce({ success: true, data: { history_kept: true } } as never);
    await expect(deleteEvent(CIRCLE_ID, EVENT_ID)).resolves.toEqual({ historyKept: true, keptPastDays: false });
    mockDelete.mockResolvedValueOnce({ success: true, data: { message: 'ok' } } as never);
    await expect(deleteEvent(CIRCLE_ID, EVENT_ID)).resolves.toEqual({ historyKept: false, keptPastDays: false });
    mockDelete.mockResolvedValueOnce(undefined as never);
    await expect(deleteEvent(CIRCLE_ID, EVENT_ID)).resolves.toEqual({ historyKept: false });
  });

  it('includes only the provided scope param', async () => {
    mockDelete.mockResolvedValue({ success: true } as never);
    await deleteEvent(CIRCLE_ID, 'parent-1', { deleteScope: 'future' });
    expect(mockDelete).toHaveBeenCalledWith(
      `/circles/${CIRCLE_ID}/events/parent-1?deleteScope=future`
    );
  });
});

describe('completeEvent', () => {
  // WHICH OCCURRENCE. `completed_at` lives on a ROW, and a recurring series is
  // addressed by its ROOT, so without a date the server can only stamp the
  // series' FIRST day. The wire shape has to match mobile's exactly — one
  // backend answers both.
  it('POSTs to the /complete endpoint with NO BODY when there is no date', async () => {
    mockPost.mockResolvedValue({ success: true, data: { event } } as never);
    await completeEvent(CIRCLE_ID, EVENT_ID);
    expect(mockPost).toHaveBeenCalledWith(`/circles/${CIRCLE_ID}/events/${EVENT_ID}/complete`);
    // ONE ARGUMENT, not an explicit `undefined` and not `{}`: the shipped web
    // app sends a body-less POST and the OLD server must keep answering it
    // through the deploy window. `toHaveBeenCalledWith` alone would pass for
    // `post(path, undefined)` too, so the arity is asserted directly.
    expect(mockPost.mock.calls[0]).toHaveLength(1);
  });

  it('sends { scheduled_date } when an occurrence date is given', async () => {
    mockPost.mockResolvedValue({ success: true, data: { event } } as never);
    await completeEvent(CIRCLE_ID, 'parent-1', '2026-08-06');
    expect(mockPost).toHaveBeenCalledWith(`/circles/${CIRCLE_ID}/events/parent-1/complete`, {
      // snake_case — the key the backend's completeEventSchema reads.
      scheduled_date: '2026-08-06',
    });
  });
});

describe('eventFormSchema (mirrors backend eventSchema)', () => {
  const base = { event_type: 'appointment' as const, title: 'Visit', scheduled_date: '2026-07-01' };

  it('accepts a minimal valid event', () => {
    expect(eventFormSchema.safeParse(base).success).toBe(true);
  });

  it('rejects title over the 250-char limit, accepts exactly 250, rejects empty title', () => {
    expect(eventFormSchema.safeParse({ ...base, title: 'a'.repeat(EVENT_FIELD_LIMITS.title + 1) }).success).toBe(false);
    expect(eventFormSchema.safeParse({ ...base, title: 'a'.repeat(EVENT_FIELD_LIMITS.title) }).success).toBe(true);
    expect(eventFormSchema.safeParse({ ...base, title: '' }).success).toBe(false);
  });

  it('rejects description over the 2000-char limit, accepts exactly 2000', () => {
    expect(eventFormSchema.safeParse({ ...base, description: 'a'.repeat(EVENT_FIELD_LIMITS.description + 1) }).success).toBe(false);
    expect(eventFormSchema.safeParse({ ...base, description: 'a'.repeat(EVENT_FIELD_LIMITS.description) }).success).toBe(true);
  });

  it('rejects an invalid event_type', () => {
    expect(eventFormSchema.safeParse({ ...base, event_type: 'reminder' }).success).toBe(false);
  });

  it('enforces alert_days_before between 1 and 90', () => {
    expect(eventFormSchema.safeParse({ ...base, alert_days_before: 0 }).success).toBe(false);
    expect(eventFormSchema.safeParse({ ...base, alert_days_before: 91 }).success).toBe(false);
    expect(eventFormSchema.safeParse({ ...base, alert_days_before: 30 }).success).toBe(true);
  });

  it('accepts the recurrence presets and cycle:N:M, rejects junk', () => {
    for (const rule of ['daily', 'every_other_day', 'weekly', 'monthly', 'yearly', 'cycle:7:7']) {
      expect(eventFormSchema.safeParse({ ...base, recurrence_rule: rule }).success).toBe(true);
    }
    expect(eventFormSchema.safeParse({ ...base, recurrence_rule: 'fortnightly' }).success).toBe(
      false
    );
    expect(eventFormSchema.safeParse({ ...base, recurrence_rule: 'cycle:x:y' }).success).toBe(false);
  });

  it('rejects assigned_to that is not a uuid (but allows null)', () => {
    expect(eventFormSchema.safeParse({ ...base, assigned_to: 'not-a-uuid' }).success).toBe(false);
    expect(eventFormSchema.safeParse({ ...base, assigned_to: null }).success).toBe(true);
  });
});

describe('1.4.6 delete-keep client contract', () => {
  it('P getEvents sends include_deleted_past=1 only when asked', async () => {
    mockGet.mockResolvedValue({ success: true, data: { events: [] } } as never);
    await getEvents(CIRCLE_ID, { start_date: '2026-07-01', end_date: '2026-07-07', include_deleted_past: 1 });
    expect(mockGet).toHaveBeenLastCalledWith(`/circles/${CIRCLE_ID}/events`, {
      params: { start_date: '2026-07-01', end_date: '2026-07-07', include_deleted_past: '1' },
    });
  });

  it('N getEvents without the flag sends no include_deleted_past (Today, Meds, widgets unchanged)', async () => {
    mockGet.mockResolvedValue({ success: true, data: { events: [] } } as never);
    await getEvents(CIRCLE_ID, { start_date: '2026-07-01', end_date: '2026-07-07' });
    const params = (mockGet.mock.lastCall?.[1] as { params: Record<string, string> }).params;
    expect(params).not.toHaveProperty('include_deleted_past');
  });

  it('P deleteEvent reports keptPastDays from data.kept_past_days; false when answered without it; N omitted when no answer', async () => {
    mockDelete.mockResolvedValueOnce({ success: true, data: { kept_past_days: true } } as never);
    await expect(deleteEvent(CIRCLE_ID, EVENT_ID)).resolves.toMatchObject({ keptPastDays: true });
    mockDelete.mockResolvedValueOnce({ success: true, data: { message: 'ok' } } as never);
    await expect(deleteEvent(CIRCLE_ID, EVENT_ID)).resolves.toMatchObject({ keptPastDays: false });
    mockDelete.mockResolvedValueOnce(undefined as never);
    await expect(deleteEvent(CIRCLE_ID, EVENT_ID)).resolves.not.toHaveProperty('keptPastDays');
  });

  it('P getDeleteImpact returns note_count; N a malformed answer throws (the dialog then goes on without)', async () => {
    mockGet.mockResolvedValueOnce({ success: true, data: { note_count: 3 } } as never);
    await expect(
      getDeleteImpact(CIRCLE_ID, 'p-1', { deleteScope: 'future', scheduledDate: '2026-07-05' })
    ).resolves.toBe(3);
    expect(mockGet).toHaveBeenLastCalledWith(`/circles/${CIRCLE_ID}/events/p-1/delete-impact`, {
      params: { deleteScope: 'future', scheduledDate: '2026-07-05' },
      signal: undefined,
    });
    mockGet.mockResolvedValueOnce({ success: true, data: {} } as never);
    await expect(
      getDeleteImpact(CIRCLE_ID, 'p-1', { deleteScope: 'single', scheduledDate: '2026-07-05' })
    ).rejects.toThrow();
  });
});
