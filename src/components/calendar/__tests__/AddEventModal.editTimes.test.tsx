import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import { Analytics } from '@/lib/analytics';
import type { CalendarEvent } from '@/api/calendarEvents';
import { AddEventModal } from '../AddEventModal';
import { changeEditTime } from '@/test/editMedicationRows';

/**
 * EDIT MEDICATION = V2 (1.4.6, owner approval 12-05, docs/mocks-146/edit-times/). Mobile parity:
 * mobile/src/__tests__/screens/AddEventEditTimes.test.tsx. P = positive, N = negative.
 *
 * When? and What time? fold into summary rows; What time? holds "Editing <time>" + Change time, the other linked
 * times with Discontinue, and Add a time. Nothing is sent before Save. Removing a time is a discontinue (never a
 * DELETE). A new time points at the main row, holds no pill count, takes the form's dose; a stopped time added back
 * is reactivated. Partial failure names the times, with Retry that first checks what already saved.
 */

const ORIGINAL_TZ = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'America/Denver';
});
afterAll(() => {
  process.env.TZ = ORIGINAL_TZ;
});

const CIRCLE_ID = 'circle-1';
const OWNER = '11111111-1111-4111-8111-111111111111';
const NOON = '22222222-2222-4222-8222-222222222222';
const EVENING = '33333333-3333-4333-8333-333333333333';
const NINE = '44444444-4444-4444-8444-444444444444';

const mutateCreate = vi.fn();
const mutateUpdate = vi.fn();
const updateApi = vi.fn();
const setStatus = vi.fn();
const deleteApi = vi.fn();
const rosterRefetch = vi.fn();
let roster: CalendarEvent[] = [];
let canEdit = true;

vi.mock('../DoseQuietHoursNote', () => ({ DoseQuietHoursNote: () => null }));
vi.mock('@/api/drugs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/drugs')>()),
  searchDrugs: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/api/medicationPhoto', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/medicationPhoto')>()),
  getMedicationFormDetails: vi.fn().mockResolvedValue({ details: {}, photoUrl: null }),
}));
vi.mock('@/api/calendarEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/calendarEvents')>()),
  updateEvent: (...args: unknown[]) => updateApi(...args),
  setMedicationStatus: (...args: unknown[]) => setStatus(...args),
  deleteEvent: (...args: unknown[]) => deleteApi(...args),
}));
vi.mock('@/hooks/useProviders', () => ({ useProviders: () => ({ providers: [], isSuccess: true }) }));
vi.mock('@/hooks/useCalendarEvents', () => ({
  useCreateEvent: () => ({ mutateAsync: mutateCreate, isPending: false }),
  useUpdateEvent: () => ({ mutateAsync: mutateUpdate, isPending: false }),
  useCachedCircleEvents: () => roster,
  useMedicationRoster: () => ({ refetch: rosterRefetch, data: roster, fetchStatus: 'idle' }),
}));
vi.mock('@/hooks/useSeriesRoot', () => ({
  useSeriesRoot: (_c: string, event: unknown) => ({ root: event ?? null }),
}));
vi.mock('@/hooks/useCircle', () => ({
  useCircle: () => ({
    circle: undefined,
    circleSummary: undefined,
    timezone: 'America/New_York',
    members: [],
    canEdit,
    accessLevel: canEdit ? 'full' : 'view_only',
    viewOnly: !canEdit,
    readOnly: !canEdit,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));
const showToast = vi.fn();
vi.mock('@/components/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/ui')>()),
  useToast: () => ({ showToast }),
}));

const row = (id: string, time: string, over: Partial<CalendarEvent> = {}): CalendarEvent =>
  ({
    id,
    circle_id: CIRCLE_ID,
    event_type: 'medication',
    title: 'Metformin',
    medication_name: 'Metformin',
    medication_dosage: '500 mg',
    parent_event_id: null,
    scheduled_date: '2026-01-05',
    scheduled_time: time,
    recurrence_rule: 'daily',
    notifications_enabled: true,
    reminder_at_due: true,
    created_at: '2026-01-05T00:00:00Z',
    updated_at: '2026-01-05T00:00:00Z',
    ...over,
  }) as CalendarEvent;
const linked = (): CalendarEvent[] => [
  row(OWNER, '08:00:00'),
  row(NOON, '12:00:00', { refill_group_id: OWNER }),
  row(EVENING, '18:00:00', { refill_group_id: OWNER }),
];
const stoppedNine = () =>
  row(NINE, '21:00:00', { refill_group_id: OWNER, discontinued_at: '2026-02-01T00:00:00Z' });

let spies: Record<string, ReturnType<typeof vi.spyOn>> = {};
beforeEach(() => {
  vi.clearAllMocks();
  canEdit = true;
  roster = linked();
  mutateUpdate.mockResolvedValue({});
  mutateCreate.mockResolvedValue({ id: 'new-row' });
  updateApi.mockResolvedValue({});
  setStatus.mockResolvedValue({});
  rosterRefetch.mockImplementation(async () => ({ data: roster }));
  spies = {
    added: vi.spyOn(Analytics, 'medicationTimeAdded').mockImplementation(() => {}),
    stopped: vi.spyOn(Analytics, 'medicationTimeDiscontinued').mockImplementation(() => {}),
    failed: vi.spyOn(Analytics, 'medicationTimeSaveFailed').mockImplementation(() => {}),
    expanded: vi.spyOn(Analytics, 'medicationEditSectionExpanded').mockImplementation(() => {}),
    choice: vi.spyOn(Analytics, 'medicationLinkedChoice').mockImplementation(() => {}),
  };
});
afterEach(() => vi.restoreAllMocks());

function openEdit(event: CalendarEvent = roster[2]) {
  const user = userEvent.setup();
  render(<AddEventModal circleId={CIRCLE_ID} event={event} onClose={vi.fn()} />);
  return user;
}
const timesRow = () => screen.getByTestId('edit-times-row');
const whenRow = () => screen.getByTestId('edit-when-row');
const lines = () => screen.getAllByTestId('edit-times-line').map((l) => l.textContent);
const save = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByTestId('add-event-save'));
async function discontinue(user: ReturnType<typeof userEvent.setup>, time: string) {
  if (timesRow().getAttribute('aria-expanded') !== 'true') await user.click(timesRow());
  await user.click(screen.getByRole('button', { name: `Discontinue ${time}` }));
  const ask = await screen.findByRole('dialog', { name: `Discontinue ${time}?` });
  expect(ask).toHaveTextContent('Nothing changes until you tap Save changes.');
  await user.click(within(ask).getByRole('button', { name: `Discontinue ${time}` }));
}
async function addPreset(user: ReturnType<typeof userEvent.setup>, id: string) {
  if (timesRow().getAttribute('aria-expanded') !== 'true') await user.click(timesRow());
  await user.click(screen.getByTestId('med-times-add'));
  await user.click(screen.getByTestId(`med-times-add-${id}`));
}

describe('folded rows', () => {
  it('P: When? and What time? are folded summary rows; the opened time leads, the others follow', () => {
    openEdit();
    expect(whenRow()).toHaveAttribute('aria-expanded', 'false');
    expect(timesRow()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('edit-times-panel')).not.toBeVisible();
    expect(lines()).toEqual(['Editing 6:00 PM', 'Also 8:00 AM, 12:00 PM']);
    expect(screen.getByTestId('edit-when-line')).toHaveTextContent(/^Every day, from /);
    expect(screen.getByTestId('edit-times-intro')).toHaveTextContent(
      'Changes here are for 6:00 PM. If you change the name, dose, reminders or details, you choose on Save if the other times change too.'
    );
    expect(screen.queryByTestId('edit-times-changed')).toBeNull();
  });

  it('P: a changed time shows Changed and the old value; putting it back clears both', async () => {
    openEdit();
    changeEditTime('19:00');
    expect(screen.getByTestId('edit-times-changed')).toHaveTextContent('Changed');
    expect(screen.getByTestId('edit-times-was')).toHaveTextContent('Was: 8:00 AM, 12:00 PM, 6:00 PM');
    expect(lines()[0]).toBe('Editing 7:00 PM');
    changeEditTime('18:00');
    expect(screen.queryByTestId('edit-times-changed')).toBeNull();
  });

  it('P: opening a row is counted (section enum only); folding it again is not', async () => {
    const user = openEdit();
    await user.click(timesRow());
    await user.click(timesRow());
    expect(spies.expanded).toHaveBeenCalledTimes(1);
    expect(spies.expanded).toHaveBeenCalledWith({ section: 'times' });
  });

  it('P: an error opens its section and the row will not fold over it', async () => {
    const user = openEdit();
    fireEvent.change(document.getElementById('scheduled_time') as HTMLInputElement, { target: { value: '' } });
    await save(user);
    await waitFor(() => expect(timesRow()).toHaveAttribute('aria-expanded', 'true'));
    expect(document.getElementById('scheduled_time-error')).toBeVisible();
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('scheduled_time-tile')));
    await user.click(timesRow());
    expect(timesRow()).toHaveAttribute('aria-expanded', 'true');
    expect(mutateUpdate).not.toHaveBeenCalled();
  });

  it('N: a NEW medication and an as-needed edit keep the open add form (no rows)', () => {
    const { unmount } = render(<AddEventModal circleId={CIRCLE_ID} initialType="medication" onClose={vi.fn()} />);
    expect(screen.queryByTestId('edit-when-row')).toBeNull();
    unmount();
    roster = [row(OWNER, '08:00:00', { as_needed: true, as_needed_reason: 'pain' })];
    openEdit(roster[0]);
    expect(screen.queryByTestId('edit-times-row')).toBeNull();
  });

  it('N: view-only cannot open the edit form at all', () => {
    canEdit = false;
    openEdit();
    expect(screen.queryByTestId('edit-times-row')).toBeNull();
    expect(screen.queryByTestId('add-event-save')).toBeNull();
  });
});

describe('What time? list', () => {
  it('N: the opened time has no Discontinue; Change time onto another listed time is refused', async () => {
    const user = openEdit();
    await user.click(timesRow());
    expect(within(screen.getByTestId('med-times-own')).queryByRole('button', { name: /Discontinue/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Discontinue / })).toHaveLength(2);
    changeEditTime('12:00');
    expect(screen.getByTestId('med-times-own-clock')).toHaveTextContent('6:00 PM');
    expect(screen.queryByTestId('edit-times-changed')).toBeNull();
  });

  it('P: Discontinue asks first; then the row says so, with Undo; NOTHING is sent before Save', async () => {
    const user = openEdit();
    await discontinue(user, '12:00 PM');
    const item = screen.getAllByTestId('med-times-other').find((li) => li.textContent?.includes('12:00 PM'))!;
    expect(item).toHaveAttribute('data-state', 'discontinue');
    expect(item).toHaveTextContent('Discontinues when you save');
    expect(lines()).toContain('12:00 PM discontinues when you save');
    expect(setStatus).not.toHaveBeenCalled();
    expect(mutateUpdate).not.toHaveBeenCalled();
    await user.click(within(item).getByRole('button', { name: 'Undo discontinue 12:00 PM' }));
    expect(lines()).not.toContain('12:00 PM discontinues when you save');
  });

  it('P: Save discontinues (status, scope series) BEFORE the edit; never a DELETE; counted', async () => {
    const user = openEdit();
    await discontinue(user, '12:00 PM');
    await save(user);
    await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
    expect(setStatus).toHaveBeenCalledWith(CIRCLE_ID, NOON, true, 'series');
    expect(setStatus.mock.invocationCallOrder[0]).toBeLessThan(mutateUpdate.mock.invocationCallOrder[0]);
    expect(deleteApi).not.toHaveBeenCalled();
    expect(spies.stopped).toHaveBeenCalledWith({ source: 'edit', timesAfter: 2 });
  });

  it('P: Add a time: a new time with the FORM dose, pointing at the main row, no pill count of its own', async () => {
    const user = openEdit();
    fireEvent.change(screen.getByLabelText('Dosage'), { target: { value: '750 mg' } });
    await addPreset(user, 'bedtime');
    expect(screen.getByTestId('med-times-new')).toHaveTextContent('9:00 PM');
    expect(screen.getByTestId('med-times-new-dose')).toHaveTextContent('750 mg · Starts with its next dose');
    expect(lines()).toContain('Also 8:00 AM, 12:00 PM, 9:00 PM (new)');
    expect(mutateCreate).not.toHaveBeenCalled();
    await save(user);
    // The dose change asks about the other times first.
    const ask = await screen.findByRole('dialog', { name: /Change all 3 times\?/ });
    await user.click(within(ask).getByRole('button', { name: /^Only/ }));
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    const body = mutateCreate.mock.calls[0][0] as Record<string, unknown>;
    expect(body).toMatchObject({
      event_type: 'medication',
      scheduled_time: '21:00',
      refill_group_id: OWNER,
      track_refills: false,
      medication_dosage: '750 mg',
    });
    for (const k of ['quantity_remaining', 'quantity_per_refill', 'pills_per_day']) expect(body).not.toHaveProperty(k);
    expect(spies.added).toHaveBeenCalledWith({ source: 'edit', timesAfter: 4, reactivated: false });
    expect(spies.choice).toHaveBeenCalledWith(expect.objectContaining({ timeChanges: 1 }));
  });

  it('P: adding back a DISCONTINUED time reactivates that row (its history kept), no new row', async () => {
    roster = [...linked(), stoppedNine()];
    const user = openEdit(roster[2]);
    await addPreset(user, 'bedtime');
    await save(user);
    await waitFor(() => expect(setStatus).toHaveBeenCalledWith(CIRCLE_ID, NINE, false, 'series'));
    expect(mutateCreate).not.toHaveBeenCalled();
    expect(spies.added).toHaveBeenCalledWith({ source: 'edit', timesAfter: 4, reactivated: true });
  });

  it('N: the cap: at 4 times Add a time is off and says why', async () => {
    const user = openEdit();
    await addPreset(user, 'bedtime');
    expect(screen.getByTestId('med-times-add')).toBeDisabled();
    expect(screen.getByTestId('med-times-cap')).toHaveTextContent('4 times is the most for one medication.');
  });

  it('N: a time pending Discontinue is not counted or patched; the question lists it as discontinued', async () => {
    const user = openEdit();
    await discontinue(user, '12:00 PM');
    const name = screen.getByRole('combobox', { name: /Medication name/ });
    await user.clear(name);
    await user.type(name, 'Glucophage');
    await save(user);
    const ask = await screen.findByRole('dialog', { name: 'Change both times?' });
    expect(within(ask).getByTestId('linked-edit-discontinued')).toHaveTextContent(
      'Discontinued, with either answer12:00 PM · no more doses from today'
    );
    expect(within(ask).getByTestId('linked-edit-only')).toHaveTextContent('Only 6:00 PM: the other time stays as it is.');
    await user.click(within(ask).getByRole('button', { name: 'Both times' }));
    await waitFor(() => expect(updateApi).toHaveBeenCalled());
    expect(updateApi.mock.calls.map((c) => c[1])).toEqual([OWNER]);
  });
});

describe('the change question lists what changes (13-change-sheet)', () => {
  async function renameAndSave(user: ReturnType<typeof userEvent.setup>) {
    const name = screen.getByRole('combobox', { name: /Medication name/ });
    await user.clear(name);
    await user.type(name, 'Glucophage');
    await save(user);
    return screen.findByRole('dialog', { name: /Change (both|all 3) times\?/ });
  }

  it('P: one list, old to new; the plural "Only" line; the new time takes the new values', async () => {
    const user = openEdit();
    fireEvent.change(screen.getByLabelText('Dosage'), { target: { value: '750 mg' } });
    await addPreset(user, 'bedtime');
    const ask = await renameAndSave(user);
    expect(within(ask).getByTestId('linked-change-name')).toHaveTextContent('Metformin changes to Glucophage');
    expect(within(ask).getByTestId('linked-change-dose')).toHaveTextContent('500 mg changes to 750 mg');
    expect(within(ask).getByTestId('linked-edit-new-time')).toHaveTextContent(
      'New time, with either answer9:00 PM · Daily · 750 mg'
    );
    expect(within(ask).getByTestId('linked-edit-only')).toHaveTextContent(
      'Only 6:00 PM: the other times stay as they are.'
    );
    // The answers are part of the scrolling body, after the list: nothing is pinned.
    const body = within(ask).getByRole('region');
    expect(body).toContainElement(within(ask).getByRole('button', { name: 'All 3 times' }));

    await user.click(within(ask).getByRole('button', { name: /^Only/ }));
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    expect(mutateCreate.mock.calls[0][0]).toMatchObject({ medication_name: 'Glucophage', medication_dosage: '750 mg' });
    expect(updateApi).not.toHaveBeenCalled();
  });

  it('N: one short line only: no "starts today" line, and "Only" says what it leaves', async () => {
    const user = openEdit();
    const ask = await renameAndSave(user);
    expect(within(ask).getByTestId('linked-edit-only')).toHaveTextContent(
      'Only 6:00 PM: the other times stay as they are.'
    );
    expect(within(ask).queryByTestId('linked-edit-starts-today')).toBeNull();
    expect(ask).not.toHaveTextContent('Changes start today.');
  });

  it('N: a time added back keeps its own repeat: no repeat is sent for it', async () => {
    roster = [...linked(), stoppedNine()];
    const user = openEdit(roster[2]);
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    const name = screen.getByRole('combobox', { name: /Medication name/ });
    await user.clear(name);
    await user.type(name, 'Glucophage');
    await addPreset(user, 'bedtime');
    await save(user);
    const ask = await screen.findByRole('dialog', { name: 'Change all 3 times?' });
    expect(within(ask).getByTestId('linked-edit-new-time')).toHaveTextContent('9:00 PM · Daily');
    await user.click(within(ask).getByRole('button', { name: /^Only/ }));
    await waitFor(() => expect(updateApi.mock.calls.map((c) => c[1])).toEqual([NINE]));
    expect(updateApi.mock.calls[0][2]).not.toHaveProperty('recurrence_rule');
  });

  it('P: the opened time\'s own time and start date changes are listed as "only" rows; no claim for a moved start', async () => {
    const user = openEdit();
    changeEditTime('19:00');
    await user.click(whenRow());
    fireEvent.change(document.getElementById('scheduled_date') as HTMLInputElement, { target: { value: '2026-01-07' } });
    const ask = await renameAndSave(user);
    expect(within(ask).getByTestId('linked-change-time')).toHaveTextContent(/^Time, 6:00\sPM only.*6:00\sPM changes to 7:00\sPM/);
    expect(within(ask).getByTestId('linked-change-start')).toHaveTextContent(/^Starts, 6:00\sPM only.*Jan\s5,\s2026 changes to Jan\s7,\s2026/);
    // The move stays on the opened time: "All" never sends it to the others.
    await user.click(within(ask).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(updateApi).toHaveBeenCalledTimes(2));
    for (const call of updateApi.mock.calls) {
      expect(call[2]).not.toHaveProperty('scheduled_time');
      expect(call[2]).not.toHaveProperty('scheduled_date');
    }
  });

  it('P: changed pill fields are "only" rows for the opened time; unchanged ones get none', async () => {
    const photo = await import('@/api/medicationPhoto');
    vi.mocked(photo.getMedicationFormDetails).mockResolvedValueOnce({
      details: { track_refills: true, quantity_in_bottle: 30, quantity_remaining: 20, pills_per_dose: 1, alert_days_before: 7 },
      photoUrl: null,
    } as never);
    const user = openEdit(roster[0]);
    await user.click(screen.getByRole('button', { name: /More details/ }));
    const alert = await screen.findByLabelText('Alert days before empty');
    await waitFor(() => expect((alert as HTMLInputElement).value).toBe('7'));
    await user.clear(alert);
    await user.type(alert, '10');
    const ask = await renameAndSave(user);
    expect(within(ask).getByTestId('linked-change-alert_days_before')).toHaveTextContent(
      /^Alert days before empty, 8:00\sAM only.*7 changes to 10/
    );
    for (const field of ['track_refills', 'quantity_in_bottle', 'quantity_remaining', 'pills_per_dose', 'time', 'start']) {
      expect(within(ask).queryByTestId(`linked-change-${field}`), field).toBeNull();
    }
  });

  it('N: an untouched time and start date get no row', async () => {
    const user = openEdit();
    const ask = await renameAndSave(user);
    expect(within(ask).queryByTestId('linked-change-time')).toBeNull();
    expect(within(ask).queryByTestId('linked-change-start')).toBeNull();
  });

  it('P: a changed photo is uploaded to the added time too', async () => {
    const photo = await import('@/api/medicationPhoto');
    const upload = vi.spyOn(photo, 'uploadMedicationPhoto').mockResolvedValue({ storagePath: 'p' } as never);
    vi.spyOn(photo, 'prepareMedicationPhoto').mockImplementation(async (f) => ({ file: f }) as never);
    URL.createObjectURL = vi.fn(() => 'blob:new');
    URL.revokeObjectURL = vi.fn();
    const user = openEdit();
    await user.click(screen.getByRole('button', { name: /More details/ }));
    const file = new File(['x'], 'pill.jpg', { type: 'image/jpeg' });
    await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, file);
    await addPreset(user, 'bedtime');
    await save(user);
    const ask = await screen.findByRole('dialog', { name: 'Change all 3 times?' });
    expect(within(ask).getByTestId('linked-edit-new-time')).toHaveTextContent('new photo');
    await user.click(within(ask).getByRole('button', { name: /^Only/ }));
    await waitFor(() => expect(upload.mock.calls.map((c) => c[1])).toEqual([EVENING, 'new-row']));
  });

  it('N: no "stays" section, no unchanged fields, no added or discontinued rows when there are none', async () => {
    roster = [roster[0], { ...roster[1], medication_dosage: '250 mg' }, roster[2]];
    const user = openEdit();
    const ask = await renameAndSave(user);
    expect(within(ask).getByTestId('linked-changes').children).toHaveLength(1);
    expect(ask).not.toHaveTextContent(/Dose stays|250 mg|If you choose/);
    expect(within(ask).queryByTestId('linked-edit-new-time')).toBeNull();
    expect(within(ask).queryByTestId('linked-edit-discontinued')).toBeNull();
  });

  it('N: a repeat change alone asks nothing and writes the opened time only', async () => {
    const user = openEdit();
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    await save(user);
    await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog', { name: /Change (both|all 3) times\?/ })).toBeNull();
    expect(updateApi).not.toHaveBeenCalled();
  });

  it('P: a reminder change is one more row, old to new', async () => {
    const flags = { reminder_24h: false, reminder_1h: false, reminder_30m: false, reminder_15m: false };
    roster = linked().map((r) => ({ ...r, ...flags }));
    const user = openEdit();
    await user.click(screen.getByTestId('reminders-summary-row'));
    await user.click(screen.getByRole('checkbox', { name: /15 minutes before/ }));
    await save(user);
    const ask = await screen.findByRole('dialog', { name: 'Change all 3 times?' });
    expect(within(ask).getByTestId('linked-change-reminders')).toHaveTextContent(
      /Reminders.*At the scheduled time.*changes to.*15 minutes before/
    );
  });
});

describe('partial failure', () => {
  it('N: a time that did not save is named, with Retry; the success toast is not shown', async () => {
    mutateCreate.mockRejectedValueOnce(new Error('offline'));
    const user = openEdit();
    await addPreset(user, 'bedtime');
    await save(user);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.any(String), 'error', expect.anything()));
    const [message, , action] = showToast.mock.calls.find((c) => c[1] === 'error')!;
    expect(message).toBe('Saved, but 1 dose time could not be added (9:00 PM). Open the medication and add it again.');
    expect(action.label).toBe('Retry');
    expect(spies.failed).toHaveBeenCalledWith({ failed: 1, total: 1 });
    expect(showToast).not.toHaveBeenCalledWith(expect.any(String), 'success');
  });

  it('N: Retry first checks what already saved: a time that landed is not created twice', async () => {
    mutateCreate.mockRejectedValueOnce(new Error('answer lost'));
    const user = openEdit();
    await addPreset(user, 'bedtime');
    await save(user);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.any(String), 'error', expect.anything()));
    roster = [...linked(), row('landed', '21:00:00', { refill_group_id: OWNER })];
    const [, , action] = showToast.mock.calls.find((c) => c[1] === 'error')!;
    action.onClick();
    await waitFor(() => expect(showToast).toHaveBeenLastCalledWith('Series updated', 'success'));
    expect(rosterRefetch).toHaveBeenCalled();
    expect(mutateCreate).toHaveBeenCalledTimes(1);
  });

  it('P: Retry sends a time that did not land, with the same request (one Idempotency-Key)', async () => {
    mutateCreate.mockRejectedValueOnce(new Error('offline'));
    const user = openEdit();
    await addPreset(user, 'bedtime');
    await save(user);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.any(String), 'error', expect.anything()));
    const [, , action] = showToast.mock.calls.find((c) => c[1] === 'error')!;
    action.onClick();
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(2));
    expect(mutateCreate.mock.calls[1][0]).toBe(mutateCreate.mock.calls[0][0]);
  });
});

describe('add back a time whose end has passed (backend proof 12-05: it would return no doses)', () => {
  it('P: the reactivated row takes the opened time\'s end (none here); only the end is sent, never its dates or time', async () => {
    roster = [...linked(), { ...stoppedNine(), recurrence_end_date: '2020-01-31' } as CalendarEvent];
    const user = openEdit(roster[2]);
    await addPreset(user, 'bedtime');
    await save(user);
    await waitFor(() => expect(updateApi).toHaveBeenCalledWith(CIRCLE_ID, NINE, { recurrence_end_date: null }));
    expect(setStatus).toHaveBeenCalledWith(CIRCLE_ID, NINE, false, 'series');
  });

  it('N: a FUTURE end is left alone (no write to that row beyond the reactivate)', async () => {
    roster = [...linked(), { ...stoppedNine(), recurrence_end_date: '2099-12-31' } as CalendarEvent];
    const user = openEdit(roster[2]);
    await addPreset(user, 'bedtime');
    await save(user);
    await waitFor(() => expect(setStatus).toHaveBeenCalledWith(CIRCLE_ID, NINE, false, 'series'));
    expect(updateApi.mock.calls.filter((c) => c[1] === NINE)).toEqual([]);
  });

  it('N: the end write failing is named with Retry; Retry resends the same request (one Idempotency-Key)', async () => {
    roster = [...linked(), { ...stoppedNine(), recurrence_end_date: '2020-01-31' } as CalendarEvent];
    updateApi.mockImplementation(async (_c: string, id: string) => {
      if (id === NINE && updateApi.mock.calls.filter((c) => c[1] === NINE).length === 1) throw new Error('offline');
      return {};
    });
    const user = openEdit(roster[2]);
    await addPreset(user, 'bedtime');
    await save(user);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.any(String), 'error', expect.anything()));
    const [message, , action] = showToast.mock.calls.find((c) => c[1] === 'error')!;
    expect(message).toBe('Saved, but 1 dose time could not be added (9:00 PM). Open the medication and add it again.');
    action.onClick();
    await waitFor(() => expect(updateApi.mock.calls.filter((c) => c[1] === NINE)).toHaveLength(2));
    const [first, second] = updateApi.mock.calls.filter((c) => c[1] === NINE);
    expect(second[2]).toBe(first[2]);
  });

  it('P: Retry still resends a failed end write although the row is LIVE in the fresh read (the duplicate check is for new times only)', async () => {
    roster = [...linked(), { ...stoppedNine(), recurrence_end_date: '2020-01-31' } as CalendarEvent];
    updateApi.mockRejectedValueOnce(new Error('offline'));
    const user = openEdit(roster[2]);
    await addPreset(user, 'bedtime');
    await save(user);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.any(String), 'error', expect.anything()));
    // The status call went through: the fresh read shows 9:00 PM live again, its old end still on it.
    roster = [...linked(), { ...stoppedNine(), discontinued_at: null, recurrence_end_date: '2020-01-31' } as CalendarEvent];
    const [, , action] = showToast.mock.calls.find((c) => c[1] === 'error')!;
    action.onClick();
    await waitFor(() => expect(updateApi.mock.calls.filter((c) => c[1] === NINE)).toHaveLength(2));
    expect(updateApi.mock.calls.filter((c) => c[1] === NINE)[1][2]).toEqual({ recurrence_end_date: null });
    await waitFor(() => expect(showToast).toHaveBeenLastCalledWith('Series updated', 'success'));
  });
});


// ── H18 (docs/prep-146/medication-history-build.md). Same names on mobile. ───
describe('H18: repeat and end date stay on the opened time', () => {
  const REPEAT_KEYS = ['recurrence_rule', 'recurrence_days', 'recurrence_end_date'];
  const rename = async (user: ReturnType<typeof userEvent.setup>) => {
    const name = screen.getByRole('combobox', { name: /Medication name/ });
    await user.clear(name);
    await user.type(name, 'Glucophage');
  };
  const askDialog = () => screen.findByRole('dialog', { name: /Change (both|all 3) times\?/ });

  it('N: a repeat or end-date change sends no request for any other time', async () => {
    const user = openEdit();
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    fireEvent.change(document.getElementById('recurrence_end_date') as HTMLInputElement, {
      target: { value: '2099-03-31' },
    });
    await rename(user);
    await save(user);
    const ask = await askDialog();
    expect(within(ask).getByTestId('linked-change-repeat')).toHaveTextContent(/^Repeat, 6:00\sPM only.*Daily changes to Weekly/);
    expect(within(ask).getByTestId('linked-change-ends')).toHaveTextContent(/^Ends, 6:00\sPM only.*Mar\s31,\s2099/);
    expect(within(ask).getByTestId('linked-edit-only')).toHaveTextContent(
      /^Repeat and end date change for 6:00\sPM only\.$/
    );
    await user.click(within(ask).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(updateApi.mock.calls.map((c) => c[1])).toEqual([OWNER, NOON]));
    for (const call of updateApi.mock.calls) {
      for (const key of REPEAT_KEYS) expect(call[2]).not.toHaveProperty(key);
    }
    expect(mutateUpdate.mock.calls[0][0].data).toMatchObject({ recurrence_rule: 'weekly', recurrence_end_date: '2099-03-31' });
  });

  it('P: add, discontinue, reactivate send the planned requests in order', async () => {
    roster = [...linked(), stoppedNine()];
    const user = openEdit(roster[2]);
    await discontinue(user, '12:00 PM');
    await addPreset(user, 'bedtime');
    await save(user);
    await waitFor(() => expect(setStatus).toHaveBeenCalledTimes(2));
    expect(setStatus.mock.calls).toEqual([
      [CIRCLE_ID, NOON, true, 'series'],
      [CIRCLE_ID, NINE, false, 'series'],
    ]);
    const [stop, back] = setStatus.mock.invocationCallOrder;
    expect(stop).toBeLessThan(mutateUpdate.mock.invocationCallOrder[0]);
    expect(mutateUpdate.mock.invocationCallOrder[0]).toBeLessThan(back);
    expect(mutateCreate).not.toHaveBeenCalled();
  });

  it('P: "All" copies name, dose, reminders, details, photo', async () => {
    const flags = { reminder_24h: false, reminder_1h: false, reminder_30m: false, reminder_15m: false };
    roster = linked().map((r) => ({ ...r, ...flags }));
    const photo = await import('@/api/medicationPhoto');
    const upload = vi.spyOn(photo, 'uploadMedicationPhoto').mockResolvedValue({ storagePath: 'p' } as never);
    vi.spyOn(photo, 'prepareMedicationPhoto').mockImplementation(async (f) => ({ file: f }) as never);
    URL.createObjectURL = vi.fn(() => 'blob:new');
    URL.revokeObjectURL = vi.fn();
    const user = openEdit();
    await rename(user);
    fireEvent.change(screen.getByLabelText('Dosage'), { target: { value: '750 mg' } });
    await user.click(screen.getByTestId('reminders-summary-row'));
    await user.click(screen.getByRole('checkbox', { name: /15 minutes before/ }));
    await user.click(screen.getByRole('button', { name: /More details/ }));
    fireEvent.change(screen.getByLabelText(/Instructions/), { target: { value: 'With water' } });
    await user.upload(
      document.querySelector('input[type="file"]') as HTMLInputElement,
      new File(['x'], 'pill.jpg', { type: 'image/jpeg' })
    );
    await save(user);
    const ask = await askDialog();
    await user.click(within(ask).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(upload.mock.calls.map((c) => c[1])).toEqual([EVENING, OWNER, NOON]));
    const patches = updateApi.mock.calls.filter((c) => c[2]?.medication_name);
    expect(patches.map((c) => c[1])).toEqual([OWNER, NOON]);
    for (const call of updateApi.mock.calls) {
      for (const key of REPEAT_KEYS) expect(call[2]).not.toHaveProperty(key);
    }
    for (const call of patches) {
      expect(call[2]).toMatchObject({
        medication_name: 'Glucophage',
        medication_dosage: '750 mg',
        reminder_15m: true,
        description: 'With water',
      });
    }
  });

  it('P: analytics: medication_edit_section_expanded, medication_time_added, medication_time_discontinued fire with enums and counts only', async () => {
    const user = openEdit();
    await discontinue(user, '12:00 PM');
    await addPreset(user, 'bedtime');
    await save(user);
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(spies.added).toHaveBeenCalled());
    expect(spies.expanded.mock.calls).toEqual([[{ section: 'times' }]]);
    expect(spies.stopped.mock.calls).toEqual([[{ source: 'edit', timesAfter: 3 }]]);
    expect(spies.added.mock.calls).toEqual([[{ source: 'edit', timesAfter: 3, reactivated: false }]]);
  });

  it('N: the edit screen never sends DELETE for a time', async () => {
    const user = openEdit();
    await discontinue(user, '12:00 PM');
    await discontinue(user, '8:00 AM');
    await save(user);
    await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
    expect(deleteApi).not.toHaveBeenCalled();
  });

  it('N: cap of 4 and duplicate clock refused', async () => {
    const user = openEdit();
    await user.click(timesRow());
    changeEditTime('12:00');
    expect(screen.getByTestId('med-times-own-clock')).toHaveTextContent('6:00 PM');
    await addPreset(user, 'bedtime');
    expect(screen.getByTestId('med-times-add')).toBeDisabled();
  });

  it('N: view-only sees no edit', () => {
    canEdit = false;
    openEdit();
    expect(screen.queryByTestId('edit-times-row')).toBeNull();
    expect(screen.queryByTestId('add-event-save')).toBeNull();
  });

  it('N: large text and dark: nothing clipped (layout guards)', async () => {
    const user = openEdit();
    await user.click(timesRow());
    // No new surface truncates, fixes a pixel height or hard-codes a colour (it grows with text and follows the theme).
    const { readFileSync } = await import('node:fs');
    for (const file of ['EditSummaryRow.tsx', 'MedicationTimesEditor.tsx', 'LinkedChangeList.tsx']) {
      const source = readFileSync(`src/components/calendar/${file}`, 'utf8');
      expect(source, file).not.toMatch(/\btruncate\b|line-clamp|(?<![-\w])h-\[\d+px\]|#[0-9a-fA-F]{6}\b/);
    }
  });
});

describe('H18 review: the When? row, the cap at Save and a failed discontinue', () => {
  const fourth = () => row(NINE, '21:00:00', { refill_group_id: OWNER });
  const setTime = async (user: ReturnType<typeof userEvent.setup>) => addPreset(user, 'bedtime');

  it('P: a changed When? row says "For 6:00 PM only"', async () => {
    const user = openEdit();
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    expect(whenRow()).toHaveTextContent('For 6:00 PM only');
  });

  it('N: an unchanged When? row, and a medication with one time, say no such thing', async () => {
    const first = openEdit();
    expect(whenRow()).not.toHaveTextContent(/For .* only/);
    await first.click(whenRow());
    cleanup();
    roster = [row(OWNER, '08:00:00')];
    const user = openEdit(roster[0]);
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    expect(whenRow()).not.toHaveTextContent(/For .* only/);
  });

  it('N: cap at Save: someone else added a time meanwhile; nothing is sent and the reason is shown', async () => {
    const user = openEdit();
    await setTime(user);
    roster = [...linked(), row('landed', '15:00:00', { refill_group_id: OWNER })];
    await save(user);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('4 times is the most for one medication.', 'error'));
    expect(setStatus).not.toHaveBeenCalled();
    expect(mutateUpdate).not.toHaveBeenCalled();
    expect(mutateCreate).not.toHaveBeenCalled();
    expect(updateApi).not.toHaveBeenCalled();
  });

  it('N: an added time that is live at Save is not created again', async () => {
    const user = openEdit();
    await setTime(user);
    roster = [...linked(), fourth()];
    await save(user);
    await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
    expect(mutateCreate).not.toHaveBeenCalled();
  });

  it('N: a Discontinue that fails keeps that time, so the add that would be a 5th is not sent', async () => {
    roster = [...linked(), fourth()];
    setStatus.mockRejectedValue(new Error('offline'));
    const user = openEdit(roster[2]);
    await discontinue(user, '12:00 PM');
    await user.click(screen.getByTestId('med-times-add'));
    fireEvent.change(document.getElementById('add_time') as HTMLInputElement, { target: { value: '15:00' } });
    await save(user);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.any(String), 'error', expect.anything()));
    expect(mutateCreate).not.toHaveBeenCalled();
    // Retry with the Discontinue still failing: still no 5th time.
    const [, , action] = showToast.mock.calls.find((c) => c[1] === 'error')!;
    action.onClick();
    await waitFor(() => expect(setStatus).toHaveBeenCalledTimes(2));
    expect(mutateCreate).not.toHaveBeenCalled();
  });

  it('P: Retry after the Discontinue goes through sends the held-back time', async () => {
    roster = [...linked(), fourth()];
    setStatus.mockRejectedValueOnce(new Error('offline'));
    const user = openEdit(roster[2]);
    await discontinue(user, '12:00 PM');
    await user.click(screen.getByTestId('med-times-add'));
    fireEvent.change(document.getElementById('add_time') as HTMLInputElement, { target: { value: '15:00' } });
    await save(user);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.any(String), 'error', expect.anything()));
    const [, , action] = showToast.mock.calls.find((c) => c[1] === 'error')!;
    action.onClick();
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
  });
});
