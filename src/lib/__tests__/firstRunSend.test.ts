import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createEvent } from '@/api/calendarEvents';
import { resetFirstRunSendForTests, sendFirstRunItems } from '../firstRunCreate';
import { clearFirstRun, peekFirstRunDraft, setFirstRunItem, type FirstRunItemDraft } from '../firstRunDraft';
import { DEFAULT_REMINDERS, draftedProps, isItemComplete, primaryBody } from '../firstRunItem';
import { readFirstMedNote } from '../firstMedNote';

vi.mock('@/api/calendarEvents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/calendarEvents')>();
  return { ...actual, createEvent: vi.fn() };
});
const mockCreateEvent = vi.mocked(createEvent);

const TODAY = '2026-12-05';
const MED: FirstRunItemDraft = {
  type: 'medication',
  title: 'Metformin',
  dosage: '500 mg',
  repeat: 'daily',
  date: TODAY,
  times: ['08:00', '21:00'],
  reminders: DEFAULT_REMINDERS,
};

beforeEach(() => {
  vi.clearAllMocks();
  resetFirstRunSendForTests();
  clearFirstRun();
  window.sessionStorage.clear();
});

describe('sendFirstRunItems (1.4.6: the drafted item, sent after the circle exists)', () => {
  it('POSITIVE: a two-time medication sends two requests, each with its stored key, and records progress', async () => {
    setFirstRunItem(MED);
    const keys = peekFirstRunDraft()!.itemKeys;
    mockCreateEvent.mockResolvedValueOnce({ id: 'e1' } as never).mockResolvedValueOnce({ id: 'e2' } as never);
    const out = await sendFirstRunItems('c1', TODAY);
    expect(out).toEqual({ sent: 2, itemType: 'medication' });
    expect(mockCreateEvent).toHaveBeenCalledTimes(2);
    expect(mockCreateEvent.mock.calls[0][0]).toBe('c1');
    expect(mockCreateEvent.mock.calls[0][2]).toEqual({ idempotencyKey: keys[0] });
    expect(mockCreateEvent.mock.calls[1][2]).toEqual({ idempotencyKey: keys[1] });
    expect(peekFirstRunDraft()).toMatchObject({ sentCount: 2, primaryEventId: 'e1', circleId: 'c1' });
  });

  it('POSITIVE: the first body carries the medication fields, the typed time and no default time', () => {
    const body = primaryBody(MED, TODAY) as unknown as Record<string, unknown>;
    expect(body).toMatchObject({
      title: 'Metformin',
      medication_name: 'Metformin',
      medication_dosage: '500 mg',
      scheduled_date: TODAY,
      entry_source: 'form',
    });
    expect(String(body.scheduled_time)).toMatch(/^08:00/);
  });

  it.each(['every_other_day', 'monthly', 'yearly'] as const)(
    'POSITIVE Custom (mobile parity): %s is sent as its own rule',
    (repeat) => {
      const body = primaryBody({ ...MED, repeat }, TODAY) as unknown as Record<string, unknown>;
      expect(body.recurrence_rule).toBe(repeat);
    }
  );

  it('POSITIVE Custom Once: a single dose (no rule); NEGATIVE: no end date even when one was picked', () => {
    const body = primaryBody({ ...MED, repeat: 'once', endDate: '2026-12-20' }, TODAY) as unknown as Record<string, unknown>;
    expect(body).not.toHaveProperty('recurrence_rule');
    expect(body).not.toHaveProperty('recurrence_end_date');
    expect(body.scheduled_time).toBeTruthy();
  });

  it('NEGATIVE: an as-needed medication is sent with notifications OFF (no schedule; mobile twin)', () => {
    const body = primaryBody({ ...MED, repeat: 'as_needed', times: [] }, TODAY) as unknown as Record<string, unknown>;
    expect(body.notifications_enabled).toBe(false);
    expect(body).not.toHaveProperty('scheduled_time');
  });

  it('NEGATIVE: an end date earlier than the rolled start is dropped; POSITIVE: a later one is kept', () => {
    const rolled = primaryBody({ ...MED, date: '2026-12-01', endDate: '2026-12-03' }, TODAY) as unknown as Record<string, unknown>;
    expect(rolled).not.toHaveProperty('recurrence_end_date');
    const kept = primaryBody({ ...MED, endDate: '2026-12-20' }, TODAY) as unknown as Record<string, unknown>;
    expect(kept.recurrence_end_date).toBe('2026-12-20');
  });

  it('NEGATIVE: a retry after a failure sends NO duplicate: the sent request is skipped, the failed one reuses its key and the same bytes', async () => {
    setFirstRunItem(MED);
    const keys = peekFirstRunDraft()!.itemKeys;
    mockCreateEvent
      .mockResolvedValueOnce({ id: 'e1' } as never)
      .mockRejectedValueOnce(new Error('network'));
    await expect(sendFirstRunItems('c1', TODAY)).rejects.toThrow('network');
    expect(peekFirstRunDraft()!.sentCount).toBe(1);
    const failedBody = JSON.stringify(mockCreateEvent.mock.calls[1][1]);

    // Retry the next day (a reload after midnight): the frozen send date keeps the body byte-stable.
    mockCreateEvent.mockResolvedValueOnce({ id: 'e2' } as never);
    await sendFirstRunItems('c1', '2026-12-06');
    expect(mockCreateEvent).toHaveBeenCalledTimes(3);
    // The first dose was NOT sent again.
    const retried = mockCreateEvent.mock.calls[2];
    expect(retried[2]).toEqual({ idempotencyKey: keys[1] });
    expect(JSON.stringify(retried[1])).toBe(failedBody);
    expect(peekFirstRunDraft()!.sentCount).toBe(2);
  });

  it('NEGATIVE: two calls at once (double mount) send each request once', async () => {
    setFirstRunItem({ ...MED, times: ['08:00'] });
    let resolve!: (v: unknown) => void;
    mockCreateEvent.mockReturnValue(new Promise((r) => (resolve = r)) as never);
    const a = sendFirstRunItems('c1', TODAY);
    const b = sendFirstRunItems('c1', TODAY);
    resolve({ id: 'e1' });
    await Promise.all([a, b]);
    expect(mockCreateEvent).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: a skipped item (or no draft) sends nothing', async () => {
    setFirstRunItem(null);
    expect(await sendFirstRunItems('c1', TODAY)).toEqual({ sent: 0, itemType: null });
    clearFirstRun();
    expect(await sendFirstRunItems('c1', TODAY)).toEqual({ sent: 0, itemType: null });
    expect(mockCreateEvent).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a medication with no time is not complete (Add stays disabled); an appointment needs one too', () => {
    expect(isItemComplete({ ...MED, times: [] })).toBe(false);
    expect(isItemComplete({ ...MED, repeat: 'as_needed', times: [] })).toBe(true);
    expect(isItemComplete({ type: 'appointment', title: 'Dr. Lee', times: [] })).toBe(false);
    expect(isItemComplete({ type: 'task', title: 'Groceries', times: [] })).toBe(true);
    expect(isItemComplete({ ...MED, title: '  ' })).toBe(false);
  });

  it('NEGATIVE: the drafted-item analytics carry enums, counts and booleans only (no title, dosage or reason)', () => {
    const props = draftedProps({ ...MED, asNeededReason: 'pain' });
    const dump = JSON.stringify(props);
    expect(dump).not.toContain('Metformin');
    expect(dump).not.toContain('500 mg');
    expect(dump).not.toContain('pain');
    Object.values(props).forEach((v) => expect(['string', 'number', 'boolean']).toContain(typeof v));
    expect(props).toMatchObject({ itemType: 'medication', hasTime: true, doseCount: 2, asNeeded: false });
  });

  it('NEGATIVE: the first-run AddEventModal no longer offers tips (1.4.6: Today asks) - source guard', () => {
    const src = readFileSync(join(__dirname, '../../components/calendar/AddEventModal.tsx'), 'utf8');
    expect(src).not.toContain('<TipsOffer');
  });
});

describe('build 5: the first medication note on the sign-up path', () => {
  const ONE: FirstRunItemDraft = { ...MED, times: ['08:00'] };
  const answer = (scheduled_date: string): void => {
    mockCreateEvent.mockResolvedValue({ id: 'e1', scheduled_date, scheduled_time: '08:00:00' } as never);
  };
  beforeEach(() => window.localStorage.clear());

  it('POSITIVE: a start the server moved to tomorrow leaves the Mark it note for today', async () => {
    setFirstRunItem(ONE);
    answer('2026-12-06');
    await sendFirstRunItems('c1', TODAY);
    expect(readFirstMedNote('c1', TODAY)).toEqual({
      eventId: 'e1',
      name: 'Metformin',
      dosage: '500 mg',
      time: '08:00:00',
      day: TODAY,
      startDate: '2026-12-06',
      marked: false,
    });
  });

  it.each([
    ['a start today', ONE, TODAY],
    ['a later date the person picked', { ...ONE, date: '2026-12-09' }, '2026-12-09'],
    ['a weekly set without today (Saturday)', { ...ONE, repeat: 'days_of_week', days: [1, 3] }, '2026-12-07'],
    ['a when-needed medication', { ...ONE, repeat: 'as_needed', times: [] }, '2026-12-06'],
    ['an appointment', { ...ONE, type: 'appointment' }, '2026-12-06'],
  ] as [string, FirstRunItemDraft, string][])('NEGATIVE: %s writes no note', async (_label, item, start) => {
    setFirstRunItem(item);
    answer(start);
    await sendFirstRunItems('c1', TODAY);
    expect(mockCreateEvent).toHaveBeenCalled();
    expect(readFirstMedNote('c1', TODAY)).toBeNull();
  });
});
