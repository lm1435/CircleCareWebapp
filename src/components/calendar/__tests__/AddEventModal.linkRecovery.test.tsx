import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import { Analytics } from '@/lib/analytics';
import type { CalendarEvent } from '@/api/calendarEvents';
import { AddEventModal } from '../AddEventModal';

// AN EXTRA DOSE TIME IS NEVER SAVED WITHOUT ITS LINK (owner decision 2026-12-02).
// The pointer at the first row (`refill_group_id`) is what makes the times ONE
// medication. When the primary create answers with no id, the form looks the
// row up; found, the extra times are linked to it; not found, NOTHING more is
// sent and the partial-save warning (with Retry) is raised.
// Also here: the edit form's "applies to all N times" note for a linked medication.

const ORIGINAL_TZ = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'America/Denver';
});
afterAll(() => {
  process.env.TZ = ORIGINAL_TZ;
});

const RECIPIENT_TZ = 'America/New_York';
const CIRCLE_ID = 'circle-1';
const OWNER = '11111111-1111-4111-8111-111111111111';
const AFTERNOON = '22222222-2222-4222-8222-222222222222';
const EVENING = '33333333-3333-4333-8333-333333333333';
const SEPARATE = '44444444-4444-4444-8444-444444444444';

const mutateCreate = vi.fn();
const getEvents = vi.fn();
const mutateUpdate = vi.fn();
const updateApi = vi.fn();
const rosterRefetch = vi.fn();
let cachedEvents: CalendarEvent[] = [];
let rosterState: {
  data?: CalendarEvent[];
  isError?: boolean;
  isFetching?: boolean;
  fetchStatus?: 'idle' | 'fetching' | 'paused';
} | null = null;
vi.mock('../DoseQuietHoursNote', () => ({ DoseQuietHoursNote: () => null }));
vi.mock('@/api/drugs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/drugs')>();
  return { ...actual, searchDrugs: vi.fn().mockResolvedValue([]) };
});
vi.mock('@/api/calendarEvents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/calendarEvents')>();
  return {
    ...actual,
    getEvents: (...args: unknown[]) => getEvents(...args),
    updateEvent: (...args: unknown[]) => updateApi(...args),
  };
});
vi.mock('@/hooks/useProviders', () => ({
  useProviders: () => ({ providers: [], isSuccess: true }),
}));
vi.mock('@/hooks/useCalendarEvents', () => ({
  useCreateEvent: () => ({ mutateAsync: mutateCreate, isPending: false }),
  useUpdateEvent: () => ({ mutateAsync: mutateUpdate, isPending: false }),
  useCachedCircleEvents: () => cachedEvents,
  // The COMPLETE roster the edit form's linked note reads. It is its own query,
  // not the cached calendar windows: `rosterState` (when a test sets it) answers
  // for the roster, else the roster holds the same rows as the cache.
  useMedicationRoster: () =>
    ({ refetch: rosterRefetch, ...(rosterState ?? { data: cachedEvents, events: cachedEvents, fetchStatus: 'idle' }) }),
}));
vi.mock('@/hooks/useSeriesRoot', () => ({
  useSeriesRoot: (_c: string, event: unknown) => ({ root: event ?? null }),
}));
vi.mock('@/hooks/useCircle', () => ({
  useCircle: () => ({
    circle: undefined,
    circleSummary: undefined,
    timezone: RECIPIENT_TZ,
    members: [],
    canEdit: true,
    accessLevel: 'full',
    viewOnly: false,
    readOnly: false,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));
const showToast = vi.fn();
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast }) };
});

let recovery: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  rosterState = null;
  vi.clearAllMocks();
  cachedEvents = [];
  recovery = vi.spyOn(Analytics, 'medicationLinkRecovery').mockImplementation(() => {});
  vi.spyOn(Analytics, 'entryFormOpened').mockImplementation(() => {});
  vi.spyOn(Analytics, 'entryFormStepCompleted').mockImplementation(() => {});
  vi.spyOn(Analytics, 'timeChipSelected').mockImplementation(() => {});
  vi.spyOn(Analytics, 'medicationFormAbandoned').mockImplementation(() => {});
  vi.spyOn(Analytics, 'entrySaveTapped').mockImplementation(() => {});
  vi.spyOn(Analytics, 'medicationCreated').mockImplementation(() => {});
  vi.spyOn(Analytics, 'entrySaveFailed').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const timeChips = () => screen.getByRole('group', { name: 'Common dose times' });
const chip = (name: RegExp) => within(timeChips()).getByRole('checkbox', { name });

/** Fill a three-time Metformin and press Save. */
async function saveThreeTimes(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  render(<AddEventModal circleId={CIRCLE_ID} initialType="medication" onClose={vi.fn()} />);
  await user.type(screen.getByRole('combobox', { name: /Medication name/ }), 'Metformin');
  await user.type(screen.getByLabelText('Dosage'), '500 mg');
  await user.click(chip(/Morning/));
  await user.click(chip(/Midday/));
  await user.click(chip(/Evening/));
  await user.click(screen.getByTestId('add-event-save'));
}

/** The row the lookup returns for the primary this save just created. */
const savedPrimary = (over: Partial<CalendarEvent> = {}): CalendarEvent =>
  ({
    id: OWNER,
    circle_id: CIRCLE_ID,
    event_type: 'medication',
    title: 'Metformin',
    medication_name: 'Metformin',
    medication_dosage: '500 mg',
    parent_event_id: null,
    scheduled_date: '2026-12-02',
    scheduled_time: '08:00:00',
    recurrence_rule: 'daily',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...over,
  }) as CalendarEvent;

const retryAction = (): { label: string; onClick: () => void } => {
  const call = showToast.mock.calls.find((c) => c[1] === 'error');
  if (!call) throw new Error('no error toast');
  return call[2] as { label: string; onClick: () => void };
};

describe('new medication with several times: the link is never skipped', () => {
  it('POSITIVE the primary id came back: every extra time is POSTed pointing at it, no lookup', async () => {
    mutateCreate.mockResolvedValueOnce({ id: OWNER }).mockResolvedValue({ id: 'sibling' });
    await saveThreeTimes(userEvent.setup());
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(3));
    const [, second, third] = mutateCreate.mock.calls.map((c) => c[0]);
    expect(second).toMatchObject({ scheduled_time: '12:00', refill_group_id: OWNER });
    expect(third).toMatchObject({ scheduled_time: '18:00', refill_group_id: OWNER });
    expect(getEvents).not.toHaveBeenCalled();
    expect(recovery).not.toHaveBeenCalled();
  });

  it('POSITIVE no id came back, the lookup names the row: the extra times are linked to the RECOVERED id', async () => {
    mutateCreate.mockResolvedValueOnce(undefined).mockResolvedValue({ id: 'sibling' });
    getEvents.mockResolvedValue([savedPrimary()]);
    await saveThreeTimes(userEvent.setup());
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(3));
    const [, second, third] = mutateCreate.mock.calls.map((c) => c[0]);
    expect(second.refill_group_id).toBe(OWNER);
    expect(third.refill_group_id).toBe(OWNER);
    expect(getEvents).toHaveBeenCalledTimes(1);
    expect(getEvents.mock.calls[0][1]).toMatchObject({ event_type: 'medication' });
    // Seven days past the saved start (the server may roll it to the next chosen weekday), never two.
    const { start_date: from, end_date: to } = getEvents.mock.calls[0][1] as { start_date: string; end_date: string };
    expect((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000).toBe(7);
    expect(recovery).toHaveBeenCalledTimes(1);
    expect(recovery).toHaveBeenCalledWith({ recovered: true });
    expect(showToast).toHaveBeenCalledWith('Medication added', 'success');
  });

  it.each([
    ['the lookup finds nothing', async () => []],
    ['the lookup finds TWO candidates', async () => [savedPrimary(), savedPrimary({ id: SEPARATE })]],
    ['the only match is an OLDER medication', async () => [savedPrimary({ created_at: '2020-01-01T00:00:00Z' })]],
    ['the lookup itself fails', async () => { throw new Error('offline'); }],
  ])('NEGATIVE no id and %s: NO extra time is POSTed, the warning names the times with Retry', async (_label, lookup) => {
    mutateCreate.mockResolvedValueOnce(undefined).mockResolvedValue({ id: 'sibling' });
    getEvents.mockImplementation(lookup);
    await saveThreeTimes(userEvent.setup());
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    // The primary only: never a time without its link.
    expect(mutateCreate).toHaveBeenCalledTimes(1);
    expect(mutateCreate.mock.calls.every((c) => !('refill_group_id' in c[0]) || c[0].refill_group_id)).toBe(true);
    expect(showToast.mock.calls[0][0]).toBe(
      'Saved, but 2 dose times could not be added (12:00, 18:00). Open the medication and add them again.'
    );
    expect(showToast.mock.calls[0][1]).toBe('error');
    expect(retryAction().label).toBe('Retry');
    expect(recovery).toHaveBeenCalledWith({ recovered: false });
    expect(showToast).not.toHaveBeenCalledWith('Medication added', 'success');
  });

  it('POSITIVE Retry looks again; once the row is found the times are created LINKED, then the success toast', async () => {
    mutateCreate.mockResolvedValueOnce(undefined).mockResolvedValue({ id: 'sibling' });
    getEvents.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue([savedPrimary()]);
    await saveThreeTimes(userEvent.setup());
    await waitFor(() => expect(showToast).toHaveBeenCalledTimes(1));
    expect(mutateCreate).toHaveBeenCalledTimes(1);

    // First Retry: still unknown -> still nothing sent, the warning comes back.
    retryAction().onClick();
    await waitFor(() => expect(showToast).toHaveBeenCalledTimes(2));
    expect(mutateCreate).toHaveBeenCalledTimes(1);
    expect(showToast.mock.calls[1][1]).toBe('error');

    // Second Retry: found -> both times, each pointing at the primary.
    (showToast.mock.calls[1][2] as { onClick: () => void }).onClick();
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(3));
    expect(mutateCreate.mock.calls.slice(1).map((c) => c[0].refill_group_id)).toEqual([OWNER, OWNER]);
    await waitFor(() => expect(showToast).toHaveBeenLastCalledWith('Medication added', 'success'));
  });

  it('NEGATIVE a ONE-time medication with no id back never looks anything up', async () => {
    mutateCreate.mockResolvedValueOnce(undefined);
    const user = userEvent.setup();
    render(<AddEventModal circleId={CIRCLE_ID} initialType="medication" onClose={vi.fn()} />);
    await user.type(screen.getByRole('combobox', { name: /Medication name/ }), 'Metformin');
    await user.click(chip(/Morning/));
    await user.click(screen.getByTestId('add-event-save'));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Medication added', 'success'));
    expect(mutateCreate).toHaveBeenCalledTimes(1);
    expect(getEvents).not.toHaveBeenCalled();
    expect(recovery).not.toHaveBeenCalled();
  });
});

describe('editing a linked medication: the app asks, the customer decides (2026-12-03)', () => {
  const row = (id: string, time: string, over: Partial<CalendarEvent> = {}): CalendarEvent =>
    savedPrimary({ id, scheduled_time: time, title: 'Ibuprofen', medication_name: 'Ibuprofen', ...over });
  const linked = (): CalendarEvent[] => [
    row(OWNER, '08:00:00', { medication_group_id: OWNER }),
    row(AFTERNOON, '12:00:00', { medication_group_id: OWNER }),
    row(EVENING, '18:00:00', { medication_group_id: OWNER }),
  ];
  let choice: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    mutateUpdate.mockResolvedValue({});
    updateApi.mockResolvedValue({});
    choice = vi.spyOn(Analytics, 'medicationLinkedChoice').mockImplementation(() => {});
    vi.spyOn(Analytics, 'medicationLinkedEditFailed').mockImplementation(() => {});
  });
  const editName = async (event: CalendarEvent, name = 'Advil') => {
    const user = userEvent.setup();
    render(<AddEventModal circleId={CIRCLE_ID} event={event} onClose={vi.fn()} />);
    const field = screen.getByRole('combobox', { name: /Medication name/ });
    await user.clear(field);
    await user.type(field, name);
    await user.click(screen.getByTestId('add-event-save'));
    return user;
  };
  const chips = (el: HTMLElement) => within(within(el).getByTestId('linked-timeline')).getAllByRole('listitem').map((li) => (li.textContent ?? '').replace(/\u00a0/g, ' '));
  const dialog = () => screen.findByRole('dialog', { name: /^Apply the (name|dose) change to (both|all \d) times\?$/ });

  it('POSITIVE the cancelled customer: rename the 6 PM time -> asked, "All 3 times" saves it and sends ONLY the name to 8 AM and 12 PM', async () => {
    cachedEvents = linked();
    const user = await editName(linked()[2]);
    const ask = await dialog();
    expect(ask).toHaveAccessibleName('Apply the name change to all 3 times?');
    // v5: the times are a timeline (the time only; the opened one carries the "this one" pill), no lead sentence
    expect(ask).not.toHaveTextContent('is taken at');
    expect(chips(ask)).toEqual(['8:00 AM', '12:00 PM', '6:00 PMthis one']);
    // Save stays at rest while the question is open: nothing is sent and nothing spins.
    expect(screen.getByTestId('add-event-save')).not.toHaveAttribute('aria-busy');
    expect(screen.getByTestId('add-event-save')).not.toBeDisabled();
    expect(mutateUpdate).not.toHaveBeenCalled();
    await user.click(within(ask).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(updateApi).toHaveBeenCalledTimes(2));
    expect(mutateUpdate.mock.calls[0][0].eventId).toBe(EVENING);
    expect(updateApi.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      [OWNER, { title: 'Advil', medication_name: 'Advil' }],
      [AFTERNOON, { title: 'Advil', medication_name: 'Advil' }],
    ]);
    expect(choice).toHaveBeenCalledWith({ action: 'edit', choice: 'all', total: 3, doseDiffers: false, timeChanges: 0 });
    expect(showToast).toHaveBeenCalledWith(expect.any(String), 'success');
  });

  it('POSITIVE "Only 6:00 PM" saves that time alone: nothing is sent to the others', async () => {
    cachedEvents = linked();
    const user = await editName(linked()[2]);
    await user.click(within(await dialog()).getByRole('button', { name: 'Only 6:00 PM' }));
    await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
    expect(updateApi).not.toHaveBeenCalled();
    expect(choice).toHaveBeenCalledWith({ action: 'edit', choice: 'one', total: 3, doseDiffers: false, timeChanges: 0 });
  });

  it('POSITIVE two times: "Apply the name change to both times?" / "Both times"', async () => {
    cachedEvents = linked().slice(0, 2);
    await editName(cachedEvents[0]);
    const ask = await dialog();
    expect(within(ask).getByRole('button', { name: 'Both times' })).toBeInTheDocument();
    expect(within(ask).getByRole('button', { name: 'Only 8:00 AM' })).toBeInTheDocument();
  });

  it('NEGATIVE closing the question saves NOTHING and keeps the form open', async () => {
    cachedEvents = linked();
    const user = await editName(linked()[0]);
    await dialog();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Apply the .+ change to all \d times\?$/ })).toBeNull());
    expect(mutateUpdate).not.toHaveBeenCalled();
    expect(updateApi).not.toHaveBeenCalled();
    expect(screen.getByTestId('add-event-save')).toBeInTheDocument();
  });

  it('POSITIVE (owner 2026-12-04): a linked time with a DIFFERENT dose is asked about; the list shows the change; only the name travels', async () => {
    const [a, b] = linked();
    cachedEvents = [a, { ...b, medication_dosage: '20mg' }];
    const user = await editName(a);
    const ask = await dialog();
    expect(within(ask).getByTestId('linked-change-name')).toHaveTextContent('Ibuprofen changes to Advil');
    expect(ask).toHaveAccessibleName('Apply the name change to both times?');
    expect(within(within(ask).getByTestId('linked-timeline')).getAllByRole('listitem')).toHaveLength(2);
    expect(within(ask).queryByTestId('linked-change-dose')).toBeNull();
    await user.click(within(ask).getByRole('button', { name: 'Both times' }));
    await waitFor(() => expect(updateApi).toHaveBeenCalledTimes(1));
    expect(updateApi.mock.calls[0][2]).toEqual({ title: 'Advil', medication_name: 'Advil' });
    expect(choice).toHaveBeenCalledWith({ action: 'edit', choice: 'all', total: 2, doseDiffers: true, timeChanges: 0 });
  });

  it('POSITIVE: a dose change splits "old to new" by time when the old doses differ', async () => {
    const [a, b] = linked();
    cachedEvents = [a, { ...b, medication_dosage: '20mg' }];
    const user = userEvent.setup();
    render(<AddEventModal circleId={CIRCLE_ID} event={a} onClose={vi.fn()} />);
    const field = screen.getByRole('textbox', { name: /Dose|Dosage/i });
    await user.clear(field);
    await user.type(field, '40mg');
    await user.click(screen.getByTestId('add-event-save'));
    const ask = await dialog();
    const row = within(ask).getByTestId('linked-change-dose');
    expect(row).toHaveTextContent(/8:00\sAM: .* changes to 40mg/);
    expect(row).toHaveTextContent(/12:00\sPM: .*20mg changes to 40mg/);
  });

  it('Cancel is a full-width outlined button above Only (outlined) and All (filled, last); it saves nothing and keeps the form', async () => {
    cachedEvents = linked();
    const user = await editName(linked()[0]);
    const ask = await dialog();
    const cancel = within(ask).getByTestId('confirm-dialog-close');
    expect(cancel).toHaveTextContent('Cancel');
    expect(cancel.className).toContain('w-full');
    expect(cancel.className).toContain('border-line-strong');
    expect(within(ask).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Cancel',
      expect.stringMatching(/^Only /),
      'All 3 times',
    ]);
    await user.click(cancel);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Apply the .+ change to all \d times\?$/ })).toBeNull());
    expect(mutateUpdate).not.toHaveBeenCalled();
    expect(updateApi).not.toHaveBeenCalled();
    expect(screen.getByTestId('add-event-save')).toBeInTheDocument();
    expect(choice).toHaveBeenCalledWith({ action: 'edit', choice: 'dismissed', total: 3, doseDiffers: false, timeChanges: 0 });
  });

  it('NEGATIVE one time fails: the toast names it, says it did not change, and Retry sends ONLY that one', async () => {
    cachedEvents = linked();
    updateApi.mockImplementation(async (_c: string, id: string) => {
      if (id === AFTERNOON) throw new Error('offline');
      return {};
    });
    const user = await editName(linked()[2]);
    await user.click(within(await dialog()).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(
      'Saved, except for 12:00 PM. Those times did not change.', 'error', expect.anything()));
    expect(showToast).not.toHaveBeenCalledWith(expect.any(String), 'success');
    updateApi.mockReset();
    updateApi.mockResolvedValue({});
    retryAction().onClick();
    await waitFor(() => expect(updateApi).toHaveBeenCalledTimes(1));
    expect(updateApi.mock.calls[0][1]).toBe(AFTERNOON);
  });

  it('NEGATIVE no question: a separate twin, or one time', async () => {
    const [a] = linked();
    for (const [pool, state] of [
      [[a, row(SEPARATE, '12:00:00', { medication_group_id: SEPARATE })], null],
      [[a], null],
    ] as const) {
      vi.clearAllMocks();
      mutateUpdate.mockResolvedValue({});
      cachedEvents = [...pool];
      rosterState = state;
      const view = render(<AddEventModal circleId={CIRCLE_ID} event={a} onClose={vi.fn()} />);
      const user = userEvent.setup();
      const field = screen.getByRole('combobox', { name: /Medication name/ });
      await user.clear(field);
      await user.type(field, 'Advil');
      await user.click(screen.getByTestId('add-event-save'));
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('dialog', { name: /Change (both|all)/ })).toBeNull();
      expect(updateApi).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  describe('the roster cannot be read: the app still asks, never a silent "this time alone"', () => {
    const unchecked = () => screen.findByRole('dialog', { name: "Can't check the other times" });
    beforeEach(() => {
      cachedEvents = linked();
      rosterState = { isError: true, fetchStatus: 'idle' };
      rosterRefetch.mockResolvedValue({ isError: true, data: undefined });
      vi.spyOn(Analytics, 'medicationLinkedUnchecked').mockImplementation(() => {});
    });
    it('POSITIVE: a rename asks; "Only this time" saves this time alone', async () => {
      const user = await editName(linked()[2]);
      expect(mutateUpdate).not.toHaveBeenCalled();
      await user.click(within(await unchecked()).getByRole('button', { name: 'Only this time' }));
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      expect(updateApi).not.toHaveBeenCalled();
      expect(Analytics.medicationLinkedUnchecked).toHaveBeenCalledWith({ choice: 'one' });
    });
    it('POSITIVE: "Try again" reads the roster again and asks the real question once it loads', async () => {
      const user = await editName(linked()[2]);
      rosterRefetch.mockResolvedValue({ isError: false, data: linked() });
      await user.click(within(await unchecked()).getByRole('button', { name: 'Try again' }));
      await dialog();
      expect(Analytics.medicationLinkedUnchecked).toHaveBeenCalledWith({ choice: 'retry' });
      expect(mutateUpdate).not.toHaveBeenCalled();
    });
    it('NEGATIVE: closing it saves nothing', async () => {
      const user = await editName(linked()[2]);
      await unchecked();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog', { name: "Can't check the other times" })).toBeNull());
      expect(mutateUpdate).not.toHaveBeenCalled();
      expect(Analytics.medicationLinkedUnchecked).toHaveBeenCalledWith({ choice: 'dismissed' });
    });
    it('NEGATIVE: a time-only change does not need the roster, so it saves with no question', async () => {
      const user = userEvent.setup();
      render(<AddEventModal circleId={CIRCLE_ID} event={linked()[0]} onClose={vi.fn()} />);
      await user.click(screen.getByTestId('add-event-save'));
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('dialog', { name: "Can't check the other times" })).toBeNull();
    });
  });

  it('NEGATIVE a time change alone asks nothing', async () => {
    cachedEvents = linked();
    const user = userEvent.setup();
    render(<AddEventModal circleId={CIRCLE_ID} event={linked()[0]} onClose={vi.fn()} />);
    await user.click(screen.getByTestId('add-event-save'));
    await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog', { name: /Change (both|all)/ })).toBeNull();
  });

  it('NEGATIVE while the roster loads, Save waits (never saves past the question)', () => {
    cachedEvents = linked();
    rosterState = { fetchStatus: 'fetching', isFetching: true };
    render(<AddEventModal circleId={CIRCLE_ID} event={linked()[0]} onClose={vi.fn()} />);
    expect(screen.getByTestId('add-event-save')).toBeDisabled();
  });
});
