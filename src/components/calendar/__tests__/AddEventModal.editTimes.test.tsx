import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import { Analytics } from '@/lib/analytics';
import type { CalendarEvent } from '@/api/calendarEvents';
import { AddEventModal } from '../AddEventModal';
import { changeEditTime } from '@/test/editMedicationRows';
import { queryClient } from '@/lib/queryClient';
import { queryKeys } from '@/lib/queryKeys';
import { useAuthStore } from '@/store/authStore';
import type { CircleDetail } from '@/api/circleMembers';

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
const scheduleApi = vi.fn();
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
  changeMedicationSchedule: (...args: unknown[]) => scheduleApi(...args),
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
vi.mock('@/lib/webBillingConfig', () => ({ isWebBillingConfigured: () => true }));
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
// The circle's today (America/New_York in this mock), the same instant the screen reads.
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const tomorrow = () => {
  const d = new Date(`${today()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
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
  scheduleApi.mockImplementation(async (_c: string, _id: string, body: { dry_run?: boolean }) => ({
    anchor_date: today(),
    changed: [OWNER, NOON, EVENING],
    unchanged: [],
    first_day: { [OWNER]: tomorrow(), [NOON]: today(), [EVENING]: today() },
    removed_doses: [],
    dry_run: !!body.dry_run,
  }));
  rosterRefetch.mockImplementation(async () => ({ data: roster }));
  spies = {
    added: vi.spyOn(Analytics, 'medicationTimeAdded').mockImplementation(() => {}),
    stopped: vi.spyOn(Analytics, 'medicationTimeDiscontinued').mockImplementation(() => {}),
    failed: vi.spyOn(Analytics, 'medicationTimeSaveFailed').mockImplementation(() => {}),
    expanded: vi.spyOn(Analytics, 'medicationEditSectionExpanded').mockImplementation(() => {}),
    choice: vi.spyOn(Analytics, 'medicationLinkedChoice').mockImplementation(() => {}),
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  queryClient.clear();
});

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

/** The v5 question title (names what is asked): any field, both / all 3 times. Exact titles: utils/__tests__/linkedMedicationEdit.test.ts. */
const ASK_TITLE = /^Apply (the .+ change|these changes) to (both|all 3) times\?$/;

describe('folded rows', () => {
  it('P: When? and What time? are folded summary rows; the opened time leads, the others follow', () => {
    openEdit();
    expect(whenRow()).toHaveAttribute('aria-expanded', 'false');
    expect(timesRow()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('edit-times-panel')).not.toBeVisible();
    expect(lines()).toEqual(['Editing 6:00 PM', 'Also 8:00 AM, 12:00 PM']);
    expect(screen.getByTestId('edit-when-line')).toHaveTextContent(/^Every day, from /);
    expect(screen.getByTestId('edit-times-intro')).toHaveTextContent(
      'Changes here are for the 6:00 PM time. If you change the name, dose, reminders or details, you choose on Save if the other times change too.'
    );
    expect(screen.queryByTestId('edit-times-changed')).toBeNull();
  });

  it('P (owner 12-09): with other times the "Editing" line is bold; the "Also" line is not', () => {
    openEdit();
    const [editing, also] = screen.getAllByTestId('edit-times-line');
    expect(editing).toHaveClass('font-semibold');
    expect(also).not.toHaveClass('font-semibold');
  });

  it('N (owner 12-09): a medication with ONE time shows it as plain text, like When? and Reminders', () => {
    roster = [row(OWNER, '08:00:00')];
    openEdit(roster[0]);
    const all = screen.getAllByTestId('edit-times-line');
    expect(all).toHaveLength(1);
    expect(all[0]).toHaveTextContent('Editing 8:00 AM');
    expect(all[0]).not.toHaveClass('font-semibold');
  });

  it('P: the form top line names the time as it was when the edit began, never the newly typed time (v5)', () => {
    openEdit();
    const intro = () => screen.getByTestId('edit-times-intro');
    expect(intro()).toHaveTextContent(/^Changes here are for the 6:00 PM time\./);
    changeEditTime('19:00');
    expect(intro()).toHaveTextContent(/^Changes here are for the 6:00 PM time\./);
    expect(intro()).not.toHaveTextContent('7:00 PM');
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

  it('P: the "What time?" page tip points at the folded row (it had no target: replay read "1 of 2")', () => {
    openEdit();
    const targets = document.querySelectorAll('[data-tip-target="med_time"]');
    expect(targets).toHaveLength(1);
    expect(targets[0]).toBe(timesRow());
  });

  it('N: the When? row is not a second target for that tip', () => {
    openEdit();
    expect(whenRow()).not.toHaveAttribute('data-tip-target');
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
    const ask = await screen.findByRole('dialog', { name: ASK_TITLE });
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
    const ask = await screen.findByRole('dialog', { name: ASK_TITLE });
    expect(within(ask).getByTestId('linked-edit-discontinued')).toHaveTextContent(
      'Discontinued, with either answer12:00 PM · no more doses from today'
    );
    // v5: the timeline lists the times that STAY (the discontinued one is a row above); no "Only" sentence any more
    expect(within(within(ask).getByTestId('linked-timeline')).getAllByRole('listitem')).toHaveLength(2);
    expect(within(ask).queryByTestId('linked-edit-only')).toBeNull();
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
    return screen.findByRole('dialog', { name: ASK_TITLE });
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
    // v5: the time did not change, so there is no "Time changes only..." line, and no "Only" sentence either
    expect(within(ask).queryByTestId('linked-edit-only')).toBeNull();
    // The answers are part of the scrolling body, after the list: nothing is pinned.
    const body = within(ask).getByRole('region');
    expect(body).toContainElement(within(ask).getByRole('button', { name: 'All 3 times' }));

    await user.click(within(ask).getByRole('button', { name: /^Only/ }));
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    expect(mutateCreate.mock.calls[0][0]).toMatchObject({ medication_name: 'Glucophage', medication_dosage: '750 mg' });
    expect(updateApi).not.toHaveBeenCalled();
  });

  it('N: no "starts today" line and no "Only ..." sentence while the time is unchanged', async () => {
    const user = openEdit();
    const ask = await renameAndSave(user);
    expect(within(ask).queryByTestId('linked-edit-only')).toBeNull();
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
    const ask = await screen.findByRole('dialog', { name: ASK_TITLE });
    expect(within(ask).getByTestId('linked-edit-new-time')).toHaveTextContent('9:00 PM · Daily');
    await user.click(within(ask).getByRole('button', { name: /^Only/ }));
    await waitFor(() => expect(updateApi.mock.calls.map((c) => c[1])).toEqual([NINE]));
    expect(updateApi.mock.calls[0][2]).not.toHaveProperty('recurrence_rule');
  });

  it('P: a NOT STARTED medication: the start day can move and is listed as an "only" row; no claim for a moved start', async () => {
    roster = linked().map((r) => ({ ...r, scheduled_date: '2099-01-05' }));
    const user = openEdit();
    changeEditTime('19:00');
    await user.click(whenRow());
    fireEvent.change(document.getElementById('scheduled_date') as HTMLInputElement, { target: { value: '2099-01-07' } });
    const ask = await renameAndSave(user);
    // v5: the time is a row of the TIMELINE (old struck -> new, "this one"), no longer an "only" row of the list
    expect(within(ask).queryByTestId('linked-change-time')).toBeNull();
    const edited = within(ask).getAllByTestId('linked-timeline-row').find((r) => r.hasAttribute('data-this-one'))!;
    expect(within(edited).getByTestId('linked-timeline-old')).toHaveTextContent(/^6:00\sPM$/);
    expect(edited).toHaveTextContent(/7:00\sPM/);
    expect(within(ask).getByTestId('linked-edit-only')).toHaveTextContent('Time changes only the time you edited.');
    expect(within(ask).getByTestId('linked-change-start')).toHaveTextContent(/^Starts, 6:00\sPM only.*Jan\s5,\s2099 changes to Jan\s7,\s2099/);
    // The move stays on the opened time: "All" never sends it to the others.
    await user.click(within(ask).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(updateApi).toHaveBeenCalledTimes(2));
    for (const call of updateApi.mock.calls) {
      expect(call[2]).not.toHaveProperty('scheduled_time');
      expect(call[2]).not.toHaveProperty('scheduled_date');
    }
  });

  it('N: a STARTED medication: the start day is read-only and a save never carries a changed one', async () => {
    const user = openEdit();
    await user.click(whenRow());
    expect(document.getElementById('scheduled_date-tile') ?? document.getElementById('scheduled_date')).toBeDisabled();
    fireEvent.change(document.getElementById('scheduled_date') as HTMLInputElement, { target: { value: '2026-02-07' } });
    const ask = await renameAndSave(user);
    expect(within(ask).queryByTestId('linked-change-start')).toBeNull();
    await user.click(within(ask).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
    expect(mutateUpdate.mock.calls[0][0].data.scheduled_date).toBe('2026-01-05');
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
    const ask = await screen.findByRole('dialog', { name: ASK_TITLE });
    expect(within(ask).getByTestId('linked-edit-new-time')).toHaveTextContent('new photo');
    await user.click(within(ask).getByRole('button', { name: /^Only/ }));
    await waitFor(() => expect(upload.mock.calls.map((c) => c[1])).toEqual(['new-row', EVENING]));
  });

  it('P: an UNCHANGED stored photo is copied to the added time as its own file; the opened time is not uploaded again', async () => {
    const photo = await import('@/api/medicationPhoto');
    vi.mocked(photo.getMedicationFormDetails).mockResolvedValue({ details: {}, photoUrl: 'https://img.test/stored.jpg' } as never);
    const upload = vi.spyOn(photo, 'uploadMedicationPhoto').mockResolvedValue({ storagePath: 'copy' } as never);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Blob(['x'], { type: 'image/jpeg' })));
    const user = openEdit();
    await addPreset(user, 'bedtime');
    await save(user);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls[0][1]).toBe('new-row');
    expect(upload.mock.calls[0][2]).toBeInstanceOf(File);
    expect(updateApi).toHaveBeenCalledWith(CIRCLE_ID, 'new-row', { medication_photo_url: 'copy' });
    vi.mocked(photo.getMedicationFormDetails).mockResolvedValue({ details: {}, photoUrl: null } as never);
  });

  it('N: removing the photo with "Only" removes it from the opened time alone; the others and an added time keep theirs', async () => {
    const photo = await import('@/api/medicationPhoto');
    vi.mocked(photo.getMedicationFormDetails).mockResolvedValue({ details: {}, photoUrl: 'https://img.test/stored.jpg' } as never);
    const del = vi.spyOn(photo, 'deleteMedicationPhoto').mockResolvedValue(undefined as never);
    const user = openEdit();
    await user.click(screen.getByRole('button', { name: /More details/ }));
    await user.click(await screen.findByRole('button', { name: 'Remove photo' }));
    await save(user);
    const ask = await screen.findByRole('dialog', { name: ASK_TITLE });
    await user.click(within(ask).getByRole('button', { name: /^Only/ }));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
    expect(del.mock.calls[0][1]).toBe(EVENING);
    vi.mocked(photo.getMedicationFormDetails).mockResolvedValue({ details: {}, photoUrl: null } as never);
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

  it('P: a repeat change alone asks, and the sheet shows the SERVER\'s first day per time', async () => {
    const user = openEdit();
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    await save(user);
    const ask = await screen.findByRole('dialog', { name: ASK_TITLE });
    const dry = scheduleApi.mock.calls[0];
    expect(dry[1]).toBe(EVENING);
    expect(dry[2]).toMatchObject({ scope: 'link', dry_run: true, recurrence_rule: 'weekly' });
    expect(dry[2].expected_root_ids).toEqual([OWNER, NOON, EVENING].sort());
    const starts = within(ask).getByTestId('linked-change-firstDays');
    expect(starts).toHaveTextContent('Starts from');
    expect(starts).toHaveTextContent(/6:00\sPM and 12:00\sPM.*from today|12:00\sPM and 6:00\sPM.*from today/);
    expect(starts).toHaveTextContent(/8:00\sAM.*from tomorrow/);
    expect(mutateUpdate).not.toHaveBeenCalled();
    expect(scheduleApi).toHaveBeenCalledTimes(1);
  });

  describe('the dry-run preview of a repeat change (two or more times) is refused', () => {
    const retryShown = () => showToast.mock.calls.some((c) => (c[2] as { label?: string } | undefined)?.label === 'Retry');
    async function weeklyThenSave() {
      const user = openEdit();
      await user.click(whenRow());
      await user.click(screen.getByRole('radio', { name: 'Every week' }));
      await save(user);
    }
    it('P: a VIEW_ONLY refusal shows the permission notice with no Retry, nothing written', async () => {
      scheduleApi.mockRejectedValueOnce({ error: { code: 'VIEW_ONLY' } });
      await weeklyThenSave();
      await waitFor(() =>
        expect(showToast).toHaveBeenCalledWith("You don't have permission to make changes in this circle.", 'error')
      );
      expect(retryShown()).toBe(false);
      expect(showToast).not.toHaveBeenCalledWith(expect.stringMatching(/not saved/), 'error', expect.anything());
      expect(screen.queryByRole('dialog', { name: ASK_TITLE })).toBeNull();
      expect(scheduleApi).toHaveBeenCalledTimes(1);
      expect(mutateUpdate).not.toHaveBeenCalled();
    });
    it('P: a lapsed plan (SUBSCRIPTION_REQUIRED) shows the lapse notice with no Retry, nothing written', async () => {
      scheduleApi.mockRejectedValueOnce({ error: { code: 'SUBSCRIPTION_REQUIRED' } });
      await weeklyThenSave();
      await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/subscription has ended|ended/i), 'info'));
      expect(retryShown()).toBe(false);
      expect(scheduleApi).toHaveBeenCalledTimes(1);
      expect(mutateUpdate).not.toHaveBeenCalled();
    });
    it.each([
      ['a network failure', new Error('offline')],
      ['a 500', { error: { code: 'SERVER_ERROR' }, status: 500 }],
      ['SCHEDULE_CHANGES_OFF', { error: { code: 'SCHEDULE_CHANGES_OFF' } }],
    ])('N: %s still offers Retry', async (_n, err) => {
      scheduleApi.mockRejectedValueOnce(err);
      await weeklyThenSave();
      await waitFor(() =>
        expect(showToast).toHaveBeenCalledWith(
          'The repeat could not be saved. Nothing after it was changed.',
          'error',
          expect.objectContaining({ label: 'Retry' })
        )
      );
      expect(mutateUpdate).not.toHaveBeenCalled();
    });
    // The real web client rejects with the response BODY (error.response.data): no status field.
    describe.each([['VIEW_ONLY'], ['FORBIDDEN'], ['READ_ONLY_MEMBER']])('single-time schedule step, body-only %s', (code) => {
      it('P: the permission notice, no Retry, nothing else written', async () => {
        roster = [row(OWNER, '08:00:00')];
        scheduleApi.mockRejectedValueOnce({ success: false, error: { code, message: 'refused' } });
        const user = openEdit(roster[0]);
        await user.click(whenRow());
        await user.click(screen.getByRole('radio', { name: 'Every week' }));
        await save(user);
        await waitFor(() =>
          expect(showToast).toHaveBeenCalledWith("You don't have permission to make changes in this circle.", 'error')
        );
        expect(retryShown()).toBe(false);
        expect(scheduleApi).toHaveBeenCalledTimes(1);
        expect(mutateUpdate).not.toHaveBeenCalled();
      });
    });
    it.each([
      ['TIMEOUT', { success: false, error: { code: 'TIMEOUT', message: 'x' } }],
      ['a 500 body', { success: false, error: { code: 'INTERNAL_SERVER_ERROR', message: 'x' } }],
      ['SCHEDULE_CHANGES_OFF', { success: false, error: { code: 'SCHEDULE_CHANGES_OFF', message: 'x' } }],
    ])('N: single-time schedule step, %s still offers Retry', async (_n, err) => {
      roster = [row(OWNER, '08:00:00')];
      scheduleApi.mockRejectedValueOnce(err);
      const user = openEdit(roster[0]);
      await user.click(whenRow());
      await user.click(screen.getByRole('radio', { name: 'Every week' }));
      await save(user);
      await waitFor(() => expect(showToast).toHaveBeenCalledWith('The repeat could not be saved. Nothing after it was changed.', 'error', expect.objectContaining({ label: 'Retry' })));
    });
    it('N: a single-time medication has no dry run; its 403 on the real request is unchanged (notice, no Retry)', async () => {
      roster = [row(OWNER, '08:00:00')];
      scheduleApi.mockRejectedValueOnce({ error: { code: 'VIEW_ONLY' } });
      const user = openEdit(roster[0]);
      await user.click(whenRow());
      await user.click(screen.getByRole('radio', { name: 'Every week' }));
      await save(user);
      await waitFor(() =>
        expect(showToast).toHaveBeenCalledWith("You don't have permission to make changes in this circle.", 'error')
      );
      expect(scheduleApi).toHaveBeenCalledTimes(1);
      expect(scheduleApi.mock.calls[0][2].dry_run).toBeUndefined();
      expect(retryShown()).toBe(false);
    });
  });

  describe('Repeat: Once on a medication with linked times ends the repeat from today (BUG 7)', () => {
    const yesterday = () => {
      const d = new Date(`${today()}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() - 1);
      return d.toISOString().slice(0, 10);
    };
    async function chooseOnce(user: ReturnType<typeof userEvent.setup>) {
      await user.click(whenRow());
      await user.click(screen.getByTestId('repeat-custom'));
      await user.click(screen.getByRole('radio', { name: 'Once' }));
    }
    it('P: a started time asks Both or Only; Both = one "link" request ending every time yesterday, no rule cleared by a PATCH', async () => {
      const user = openEdit();
      await chooseOnce(user);
      await save(user);
      const ask = await screen.findByRole('dialog', { name: ASK_TITLE });
      const dry = scheduleApi.mock.calls[0][2];
      expect(dry).toMatchObject({ scope: 'link', dry_run: true, recurrence_rule: 'daily', recurrence_end_date: yesterday() });
      expect(dry.expected_root_ids).toEqual([OWNER, NOON, EVENING].sort());
      expect(mutateUpdate).not.toHaveBeenCalled();
      await user.click(within(ask).getByRole('button', { name: 'All 3 times' }));
      await waitFor(() => expect(scheduleApi).toHaveBeenCalledTimes(2));
      expect(scheduleApi.mock.calls[1][2]).toMatchObject({ scope: 'link', recurrence_rule: 'daily', recurrence_end_date: yesterday() });
      expect(scheduleApi.mock.calls[1][2].dry_run).toBeUndefined();
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalled());
      for (const call of mutateUpdate.mock.calls) {
        expect(call[0].data).not.toHaveProperty('recurrence_rule');
      }
    });
    it('P: "Only" is one request for the opened time alone', async () => {
      const user = openEdit();
      await chooseOnce(user);
      await save(user);
      const ask = await screen.findByRole('dialog', { name: ASK_TITLE });
      await user.click(within(ask).getByRole('button', { name: /^Only / }));
      await waitFor(() => expect(scheduleApi).toHaveBeenCalledTimes(2));
      expect(scheduleApi.mock.calls[1][2]).toMatchObject({ scope: 'only', recurrence_end_date: yesterday() });
      expect(scheduleApi.mock.calls[1][2].expected_root_ids).toEqual([EVENING]);
    });
    it('N: a medication that has NOT started keeps the ordinary path (no schedule request, the PATCH clears the rule)', async () => {
      roster = linked().map((r) => ({ ...r, scheduled_date: '2099-01-05' }));
      const user = openEdit();
      await chooseOnce(user);
      await save(user);
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalled());
      expect(scheduleApi).not.toHaveBeenCalled();
      expect(mutateUpdate.mock.calls[0][0].data.recurrence_rule).toBeNull();
    });
    it('N: a single-time started medication keeps the ordinary path (PATCH null, no schedule request)', async () => {
      roster = [row(OWNER, '08:00:00')];
      const user = openEdit(roster[0]);
      await chooseOnce(user);
      await save(user);
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalled());
      expect(scheduleApi).not.toHaveBeenCalled();
      expect(mutateUpdate.mock.calls[0][0].data.recurrence_rule).toBeNull();
    });
  });

  describe('BUG 4: warn before a one-time medication with a past first day is made to repeat', () => {
    const TITLE = 'Repeat from the first dose?';
    let warned: ReturnType<typeof vi.spyOn>;
    let answered: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      warned = vi.spyOn(Analytics, 'medicationPastOneOffRepeatWarned').mockImplementation(() => {});
      answered = vi.spyOn(Analytics, 'medicationPastOneOffRepeatAnswered').mockImplementation(() => {});
    });
    const oneOff = (over: Partial<CalendarEvent> = {}) => {
      roster = [row(OWNER, '08:00:00', { recurrence_rule: null, ...over })];
      return roster[0];
    };
    async function everyDayThenSave(ev: CalendarEvent) {
      const user = openEdit(ev);
      await user.click(whenRow());
      await user.click(screen.getByRole('radio', { name: 'Every day' }));
      await save(user);
      return user;
    }
    it('P: warns with the first day, Cancel writes nothing and the form keeps what was entered', async () => {
      const user = await everyDayThenSave(oneOff());
      const dlg = await screen.findByRole('dialog', { name: TITLE });
      expect(dlg).toHaveTextContent('This will repeat starting Jan 5, 2026, the day of the first dose.');
      expect(within(dlg).getByRole('button', { name: 'Repeat from Jan 5, 2026' })).toBeInTheDocument();
      expect(warned).toHaveBeenCalledWith({ daysSince: '31_plus' });
      // Cancel is a full-width outlined button ABOVE the filled primary (owner 2026-12-09).
      expect(within(dlg).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cancel', 'Repeat from Jan 5, 2026']);
      const cancelBtn = within(dlg).getByRole('button', { name: 'Cancel' });
      expect(cancelBtn.className).toContain('w-full');
      expect(cancelBtn.className).toContain('border-line-strong');
      expect(within(dlg).getByRole('button', { name: 'Repeat from Jan 5, 2026' }).className).toContain('bg-primary-fill');
      await user.click(within(dlg).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull());
      expect(answered).toHaveBeenCalledWith({ choice: 'cancelled', daysSince: '31_plus' });
      expect(mutateUpdate).not.toHaveBeenCalled();
      expect(updateApi).not.toHaveBeenCalled();
      expect(scheduleApi).not.toHaveBeenCalled();
      expect(screen.getByTestId('add-event-save')).toBeInTheDocument();
      expect(screen.getByRole('radio', { name: 'Every day' })).toBeChecked();
    });
    it('P: Repeat from {date} saves exactly as before (the old first day, the new rule), warned once', async () => {
      const user = await everyDayThenSave(oneOff());
      const dlg = await screen.findByRole('dialog', { name: TITLE });
      await user.click(within(dlg).getByRole('button', { name: 'Repeat from Jan 5, 2026' }));
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
      expect(mutateUpdate.mock.calls[0][0].data).toMatchObject({ recurrence_rule: 'daily', scheduled_date: '2026-01-05' });
      expect(warned).toHaveBeenCalledTimes(1);
      expect(answered).toHaveBeenCalledWith({ choice: 'confirmed', daysSince: '31_plus' });
      expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
    });
    it('P: a second Save tap after Cancel warns again (once per tap)', async () => {
      const user = await everyDayThenSave(oneOff());
      await user.click(within(await screen.findByRole('dialog', { name: TITLE })).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull());
      await save(user);
      await screen.findByRole('dialog', { name: TITLE });
      expect(warned).toHaveBeenCalledTimes(2);
    });
    it('N: no warning for a first day of today', async () => {
      await everyDayThenSave(oneOff({ scheduled_date: today(), scheduled_time: '23:59:00' }));
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalled());
      expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
      expect(warned).not.toHaveBeenCalled();
      expect(answered).not.toHaveBeenCalled();
    });
    it('N: no warning for a first day in the future', async () => {
      await everyDayThenSave(oneOff({ scheduled_date: '2099-01-05' }));
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalled());
      expect(warned).not.toHaveBeenCalled();
    });
    it('N: no warning for an already-repeating medication changing its repeat', async () => {
      roster = [row(OWNER, '08:00:00', { recurrence_rule: 'weekly' })];
      await everyDayThenSave(roster[0]);
      await waitFor(() => expect(scheduleApi).toHaveBeenCalled());
      expect(warned).not.toHaveBeenCalled();
    });
    it('N: no warning for a repeating medication turned to Once', async () => {
      roster = [row(OWNER, '08:00:00')];
      const user = openEdit(roster[0]);
      await user.click(whenRow());
      await user.click(screen.getByTestId('repeat-custom'));
      await user.click(screen.getByRole('radio', { name: 'Once' }));
      await save(user);
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalled());
      expect(warned).not.toHaveBeenCalled();
    });
    it('N: no warning when the one-time medication stays one-time (only the name changes)', async () => {
      const ev = oneOff();
      const user = openEdit(ev);
      const name = screen.getByLabelText(/Medication name/);
      await user.clear(name);
      await user.type(name, 'Metformin XR');
      await save(user);
      await waitFor(() => expect(mutateUpdate).toHaveBeenCalled());
      expect(warned).not.toHaveBeenCalled();
    });
  });

  it('N: opened as a physical CHILD of a started linked time, a rename asks about the name alone (its null rule is not Once)', async () => {
    const child = row('child-1', '18:00:00', { parent_event_id: EVENING, recurrence_rule: null, scheduled_date: '2026-01-06' });
    roster = [...linked(), child];
    const user = openEdit(child);
    const nameField = screen.getByRole('combobox', { name: /Medication name/ });
    await user.clear(nameField);
    await user.type(nameField, 'Glucophage');
    await save(user);
    const ask = await screen.findByRole('dialog', { name: /^Apply the name change to (both|all 3) times\?$/ });
    expect(ask).toBeInTheDocument();
    expect(scheduleApi).not.toHaveBeenCalled();
    expect(screen.queryByTestId('linked-change-ends')).toBeNull();
    expect(screen.queryByTestId('linked-change-repeat')).toBeNull();
  });

  describe('a started medication may leave its start weekday out (BUG 1)', () => {
    it('P: the start weekday chip is not locked on a started medication', async () => {
      const user = openEdit();
      await user.click(whenRow());
      await user.click(screen.getByTestId('repeat-custom'));
      await user.click(screen.getByRole('radio', { name: 'Some days' }));
      const chips = screen.getAllByRole('checkbox').filter((c) => /^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day$/.test(c.getAttribute('aria-label') ?? ''));
      expect(chips).toHaveLength(7);
      expect(chips.filter((c) => c.getAttribute('aria-disabled') === 'true')).toHaveLength(0);
      expect(screen.queryByText(/can.t be removed|stays selected|start day/i)).toBeNull();
    });
    it('N: a medication whose first day is today (not started) keeps the lock on that weekday', async () => {
      roster = linked().map((r) => ({ ...r, scheduled_date: today() }));
      const user = openEdit();
      await user.click(whenRow());
      await user.click(screen.getByTestId('repeat-custom'));
      await user.click(screen.getByRole('radio', { name: 'Some days' }));
      const chips = screen.getAllByRole('checkbox').filter((c) => /^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day$/.test(c.getAttribute('aria-label') ?? ''));
      expect(chips.filter((c) => c.getAttribute('aria-disabled') === 'true')).toHaveLength(1);
    });
  });

  it('P: a reminder change is one more row, old to new', async () => {
    const flags = { reminder_24h: false, reminder_1h: false, reminder_30m: false, reminder_15m: false };
    roster = linked().map((r) => ({ ...r, ...flags }));
    const user = openEdit();
    await user.click(screen.getByTestId('reminders-summary-row'));
    await user.click(screen.getByRole('checkbox', { name: /15 minutes before/ }));
    await save(user);
    const ask = await screen.findByRole('dialog', { name: ASK_TITLE });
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

  it('P: a 403 SUBSCRIPTION_REQUIRED on the Discontinue step (a request with no hook) shows the lapse notice, no Retry', async () => {
    setStatus.mockRejectedValue({ error: { code: 'SUBSCRIPTION_REQUIRED' } });
    const user = openEdit();
    await discontinue(user, '12:00 PM');
    await save(user);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/subscription has ended|ended/i), 'info'));
    expect(showToast.mock.calls.some((c) => c[2] && (c[2] as { label?: string }).label === 'Retry')).toBe(false);
    expect(setStatus).toHaveBeenCalledTimes(1);
    expect(mutateUpdate).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalledWith(expect.any(String), 'success');
  });

  it('P: the OWNER refused on a hook-less step is told the subscription ended, with the Upgrade action', async () => {
    queryClient.setQueryData(queryKeys.circleDetail(CIRCLE_ID), {
      id: CIRCLE_ID,
      owner_id: 'owner-1',
      members: [{ user_id: 'owner-1', role: 'owner', first_name: 'Ana' }],
    } as unknown as CircleDetail);
    useAuthStore.setState({ user: { id: 'owner-1', email: 'o@example.com', first_name: null, last_name: null } });
    setStatus.mockRejectedValue({ error: { code: 'SUBSCRIPTION_REQUIRED' } });
    const user = openEdit();
    await discontinue(user, '12:00 PM');
    await save(user);
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(expect.any(String), 'info', expect.objectContaining({ label: expect.any(String) }))
    );
    expect(showToast.mock.calls.some((c) => c[2] && (c[2] as { label?: string }).label === 'Retry')).toBe(false);
  });

  it('N: a MEMBER refused on a hook-less step gets the read-only note naming the owner, NO action', async () => {
    queryClient.setQueryData(queryKeys.circleDetail(CIRCLE_ID), {
      id: CIRCLE_ID,
      owner_id: 'owner-1',
      members: [
        { user_id: 'owner-1', role: 'owner', first_name: 'Ana' },
        { user_id: 'member-1', role: 'member', first_name: 'Luis' },
      ],
    } as unknown as CircleDetail);
    useAuthStore.setState({ user: { id: 'member-1', email: 'm@example.com', first_name: null, last_name: null } });
    setStatus.mockRejectedValue({ error: { code: 'SUBSCRIPTION_REQUIRED' } });
    const user = openEdit();
    await discontinue(user, '12:00 PM');
    await save(user);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringContaining('Ana'), 'info'));
  });

  it.each([
    ['409 DOSE_ALREADY_LOGGED', { error: { code: 'DOSE_ALREADY_LOGGED' }, status: 409 }],
    ['400 AS_NEEDED_IMMUTABLE', { error: { code: 'AS_NEEDED_IMMUTABLE' } }],
  ])('P: %s on the Discontinue request (no hook) shows a save error, never a Retry toast', async (_name, body) => {
    setStatus.mockRejectedValue(body);
    const user = openEdit();
    await discontinue(user, '12:00 PM');
    await save(user);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.any(String), 'error'));
    expect(showToast.mock.calls.some((c) => c[2] && (c[2] as { label?: string }).label === 'Retry')).toBe(false);
    expect(setStatus).toHaveBeenCalledTimes(1);
    expect(mutateUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['409 DOSE_ALREADY_LOGGED', { error: { code: 'DOSE_ALREADY_LOGGED' }, status: 409 }],
    ['400 AS_NEEDED_IMMUTABLE', { error: { code: 'AS_NEEDED_IMMUTABLE' } }],
  ])('P: %s on a hook write (added time) offers no Retry', async (_name, body) => {
    mutateCreate.mockRejectedValue(body);
    const user = openEdit();
    await addPreset(user, 'bedtime');
    await save(user);
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(showToast.mock.calls.some((c) => c[2] && (c[2] as { label?: string }).label === 'Retry')).toBe(false);
    expect(mutateCreate).toHaveBeenCalledTimes(1);
  });

  it('P: a VIEW_ONLY refusal on an added time (a hook write, which toasts itself) offers no Retry and saves nothing more', async () => {
    mutateCreate.mockRejectedValue({ error: { code: 'VIEW_ONLY' } });
    const user = openEdit();
    await addPreset(user, 'bedtime');
    await save(user);
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(showToast.mock.calls.some((c) => c[2] && (c[2] as { label?: string }).label === 'Retry')).toBe(false);
    expect(mutateCreate).toHaveBeenCalledTimes(1);
    expect(showToast).not.toHaveBeenCalledWith(expect.any(String), 'success');
  });

  it('N: a RATE_LIMIT body (no status) on the Discontinue step still offers Retry', async () => {
    setStatus.mockRejectedValueOnce({ success: false, error: { code: 'RATE_LIMIT' } });
    const user = openEdit();
    await discontinue(user, '12:00 PM');
    await save(user);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.any(String), 'error', expect.objectContaining({ label: 'Retry' })));
  });

  it('N: a 500 on the Discontinue step still offers Retry', async () => {
    setStatus.mockRejectedValueOnce({ error: { code: 'SERVER_ERROR' } });
    const user = openEdit();
    await discontinue(user, '12:00 PM');
    await save(user);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.any(String), 'error', expect.objectContaining({ label: 'Retry' })));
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
    expect(message).toBe('Saved, except for 9:00 PM. Those times did not change.');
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
  const askDialog = () => screen.findByRole('dialog', { name: ASK_TITLE });

  it('P: one schedule request for All, with the expected ids; no PATCH carries rule, days or end date', async () => {
    const user = openEdit();
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    fireEvent.change(document.getElementById('recurrence_end_date') as HTMLInputElement, {
      target: { value: '2099-03-31' },
    });
    await rename(user);
    await save(user);
    const ask = await askDialog();
    expect(within(ask).getByTestId('linked-change-repeat')).toHaveTextContent(/Repeat.*Daily changes to Weekly/);
    expect(within(ask).getByTestId('linked-change-ends')).toHaveTextContent(/Ends.*Mar\s31,\s2099/);
    expect(within(ask).queryByTestId('linked-edit-only')).toBeNull();
    expect(scheduleApi).toHaveBeenCalledTimes(1);
    await user.click(within(ask).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(scheduleApi).toHaveBeenCalledTimes(2));
    const [dry, real] = scheduleApi.mock.calls.map((c) => c[2]);
    expect(real).toEqual({ ...dry, dry_run: undefined });
    expect(real).toMatchObject({ scope: 'link', recurrence_rule: 'weekly', recurrence_end_date: '2099-03-31' });
    expect(real.expected_root_ids).toEqual([OWNER, NOON, EVENING].sort());
    await waitFor(() => expect(updateApi.mock.calls.map((c) => c[1])).toEqual([OWNER, NOON]));
    for (const call of updateApi.mock.calls) {
      for (const key of REPEAT_KEYS) expect(call[2]).not.toHaveProperty(key);
    }
    for (const key of REPEAT_KEYS) expect(mutateUpdate.mock.calls[0][0].data).not.toHaveProperty(key);
    // The schedule request goes BEFORE the name / dose / details writes.
    expect(scheduleApi.mock.invocationCallOrder[1]).toBeLessThan(mutateUpdate.mock.invocationCallOrder[0]);
  });

  it('N: "Only" sends scope only with the opened time alone', async () => {
    const user = openEdit();
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    await save(user);
    const ask = await askDialog();
    await user.click(within(ask).getByRole('button', { name: /^Only/ }));
    await waitFor(() => expect(scheduleApi).toHaveBeenCalledTimes(2));
    expect(scheduleApi.mock.calls[1][2]).toMatchObject({ scope: 'only', expected_root_ids: [EVENING] });
    expect(updateApi).not.toHaveBeenCalled();
  });

  it('N: LINK_CHANGED on the dry run redraws from a fresh roster and saves nothing', async () => {
    scheduleApi.mockRejectedValueOnce({ error: { code: 'LINK_CHANGED' } });
    const user = openEdit();
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    await save(user);
    await askDialog();
    expect(scheduleApi).toHaveBeenCalledTimes(2);
    expect(rosterRefetch).toHaveBeenCalled();
    expect(mutateUpdate).not.toHaveBeenCalled();
    expect(setStatus).not.toHaveBeenCalled();
  });

  it('N: LINK_CHANGED on the real request saves nothing more: the warning, no name or dose write', async () => {
    scheduleApi.mockImplementation(async (_c: string, _id: string, body: { dry_run?: boolean }) => {
      if (!body.dry_run) throw { error: { code: 'LINK_CHANGED' } };
      return { anchor_date: today(), changed: [OWNER], unchanged: [], first_day: { [OWNER]: today() }, removed_doses: [] };
    });
    const user = openEdit();
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    await rename(user);
    await save(user);
    const ask = await askDialog();
    await user.click(within(ask).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        'The repeat was not saved. Check the times and save again.',
        'error'
      )
    );
    expect(mutateUpdate).not.toHaveBeenCalled();
    expect(updateApi).not.toHaveBeenCalled();
  });

  it('N: LINK_CHANGED on the real request clears the pending times (they were already written), like mobile', async () => {
    scheduleApi.mockImplementation(async (_c: string, _id: string, body: { dry_run?: boolean }) => {
      if (!body.dry_run) throw { error: { code: 'LINK_CHANGED' } };
      return { anchor_date: today(), changed: [OWNER], unchanged: [], first_day: { [OWNER]: today() }, removed_doses: [] };
    });
    const user = openEdit();
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    await addPreset(user, 'bedtime');
    expect(lines().join(' ')).toContain('(new)');
    await save(user);
    const ask = await askDialog();
    await user.click(within(ask).getByRole('button', { name: /^All/ }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('The repeat was not saved. Check the times and save again.', 'error'));
    expect(lines().join(' ')).not.toContain('(new)');
  });

  it('N: a failed schedule request sends no later step, and Retry does not repeat the earlier ones', async () => {
    roster = [...linked(), stoppedNine()];
    let failReal = true;
    scheduleApi.mockImplementation(async (_c: string, _id: string, body: { dry_run?: boolean }) => {
      if (!body.dry_run && failReal) {
        failReal = false;
        throw { error: { code: 'SCHEDULE_CHANGES_OFF' } };
      }
      return { anchor_date: today(), changed: [OWNER], unchanged: [], first_day: { [OWNER]: today() }, removed_doses: [] };
    });
    const user = openEdit(roster[2]);
    await discontinue(user, '12:00 PM');
    await addPreset(user, 'bedtime');
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    await save(user);
    const ask = await askDialog();
    await user.click(within(ask).getByRole('button', { name: 'Both times' }));
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        'The repeat could not be saved. Nothing after it was changed.',
        'error',
        expect.anything()
      )
    );
    // Nothing after the schedule step went out.
    expect(mutateUpdate).not.toHaveBeenCalled();
    expect(updateApi).not.toHaveBeenCalled();
    const earlier = [setStatus.mock.calls.length, mutateCreate.mock.calls.length];
    const [, , action] = showToast.mock.calls.find((c) => c[1] === 'error')!;
    action.onClick();
    await waitFor(() => expect(mutateUpdate).toHaveBeenCalledTimes(1));
    expect([setStatus.mock.calls.length, mutateCreate.mock.calls.length]).toEqual(earlier);
  });

  it('P: what is saved equals what the sheet showed: the real request is the dry run, and the days are the server\'s', async () => {
    const user = openEdit();
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    await save(user);
    const ask = await askDialog();
    const starts = within(ask).getByTestId('linked-change-firstDays');
    expect(starts).toHaveTextContent(/8:00\sAM\s·\sfrom tomorrow/);
    await user.click(within(ask).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(scheduleApi).toHaveBeenCalledTimes(2));
    const [dry, real] = scheduleApi.mock.calls.map((c) => c[2]);
    expect(dry.dry_run).toBe(true);
    expect({ ...real, dry_run: undefined }).toEqual({ ...dry, dry_run: undefined });
  });

  it('N: an end-date-only change shows no "Starts from" row', async () => {
    const user = openEdit();
    await user.click(whenRow());
    fireEvent.change(document.getElementById('recurrence_end_date') as HTMLInputElement, {
      target: { value: '2099-03-31' },
    });
    await save(user);
    const ask = await askDialog();
    expect(within(ask).getByTestId('linked-change-ends')).toBeInTheDocument();
    expect(within(ask).queryByTestId('linked-change-firstDays')).not.toBeInTheDocument();
  });

  it('N: the dry run failing shows the standard error with Retry; nothing is written, no sheet opens', async () => {
    scheduleApi.mockRejectedValue({ error: { code: 'SCHEDULE_CHANGES_OFF' } });
    const user = openEdit();
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    await save(user);
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith('The repeat could not be saved. Nothing after it was changed.', 'error', expect.anything())
    );
    expect(screen.queryByRole('dialog', { name: ASK_TITLE })).not.toBeInTheDocument();
    expect(mutateUpdate).not.toHaveBeenCalled();
    expect(updateApi).not.toHaveBeenCalled();
    expect(setStatus).not.toHaveBeenCalled();
  });

  it('N: Cancel on a failed schedule request (the toast closed without Retry) sends nothing after it and does not retry', async () => {
    let failReal = true;
    scheduleApi.mockImplementation(async (_c: string, _id: string, body: { dry_run?: boolean }) => {
      if (!body.dry_run && failReal) {
        failReal = false;
        throw { error: { code: 'SCHEDULE_CHANGES_OFF' } };
      }
      return { anchor_date: today(), changed: [OWNER], unchanged: [], first_day: { [OWNER]: today() }, removed_doses: [] };
    });
    const user = openEdit();
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    await save(user);
    const ask = await askDialog();
    await user.click(within(ask).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.any(String), 'error', expect.anything()));
    const [, , action] = showToast.mock.calls.find((c) => c[1] === 'error')!;
    action.onClose();
    await new Promise((r) => setTimeout(r, 30));
    expect(scheduleApi).toHaveBeenCalledTimes(2);
    expect(mutateUpdate).not.toHaveBeenCalled();
    expect(updateApi).not.toHaveBeenCalled();
  });

  it('N: a one-off made a repeat has no schedule request: the opened-only "Repeat" row and its sentence stay', async () => {
    roster = linked().map((r) => ({ ...r, recurrence_rule: null }));
    const user = openEdit(roster[2]);
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    await rename(user);
    await save(user);
    // BUG 4: the past-first-day warning comes first, once; then the linked question as before.
    const warn = await screen.findByRole('dialog', { name: 'Repeat from the first dose?' });
    expect(screen.queryByRole('dialog', { name: ASK_TITLE })).toBeNull();
    await user.click(within(warn).getByRole('button', { name: /^Repeat from / }));
    const ask = await askDialog();
    expect(screen.queryByRole('dialog', { name: 'Repeat from the first dose?' })).toBeNull();
    expect(within(ask).getByTestId('linked-change-repeat')).toBeInTheDocument();
    expect(within(ask).getByTestId('linked-edit-only')).toHaveTextContent('Repeat and end date change for');
    expect(scheduleApi).not.toHaveBeenCalled();
  });

  it('P: a single-time medication that gets an added time: ONE link request naming the opened and the new time', async () => {
    roster = [row(OWNER, '08:00:00')];
    const user = openEdit(roster[0]);
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    await addPreset(user, 'bedtime');
    await save(user);
    await waitFor(() => expect(scheduleApi).toHaveBeenCalledTimes(1));
    expect(scheduleApi.mock.calls[0][2]).toMatchObject({ scope: 'link', recurrence_rule: 'weekly' });
    expect(scheduleApi.mock.calls[0][2].dry_run).toBeUndefined();
    expect(scheduleApi.mock.calls[0][2].expected_root_ids).toEqual([OWNER, 'new-row'].sort());
    expect(mutateCreate.mock.invocationCallOrder[0]).toBeLessThan(scheduleApi.mock.invocationCallOrder[0]);
  });

  it('N: a single-time medication with NO added time sends scope only (the opened time alone)', async () => {
    roster = [row(OWNER, '08:00:00')];
    const user = openEdit(roster[0]);
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    await save(user);
    await waitFor(() => expect(scheduleApi).toHaveBeenCalledTimes(1));
    expect(scheduleApi.mock.calls[0][2]).toMatchObject({ scope: 'only', expected_root_ids: [OWNER] });
  });

  it('P: an "Only" answer starts the added time on the SERVER\'s anchor day (every other day, odd distance), never the client\'s', async () => {
    scheduleApi.mockImplementation(async (_c: string, _id: string, body: { dry_run?: boolean }) => ({
      anchor_date: '2031-06-15',
      changed: [OWNER, NOON, EVENING],
      unchanged: [],
      first_day: { [OWNER]: '2031-06-15', [NOON]: '2031-06-15', [EVENING]: '2031-06-15' },
      removed_doses: [],
      dry_run: !!body.dry_run,
    }));
    // Odd distance from the start day: 2026-01-05 is not an even number of days before any "today".
    roster = linked().map((r) => ({ ...r, scheduled_date: '2026-01-06' }));
    const user = openEdit(roster[2]);
    await user.click(whenRow());
    await user.click(screen.getByTestId('repeat-custom'));
    await user.click(screen.getByRole('radio', { name: 'Every other day' }));
    await addPreset(user, 'bedtime');
    await save(user);
    const ask = await askDialog();
    await user.click(within(ask).getByRole('button', { name: /^Only/ }));
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    expect(mutateCreate.mock.calls[0][0]).toMatchObject({ scheduled_date: '2031-06-15', recurrence_rule: 'every_other_day' });
    await waitFor(() => expect(scheduleApi.mock.calls[1][2]).toMatchObject({ scope: 'only', expected_root_ids: [EVENING] }));
  });

  it('N: an END-DATE-ONLY "Only" answer keeps the app\'s own start-day arithmetic for an added time', async () => {
    scheduleApi.mockImplementation(async (_c: string, _id: string, body: { dry_run?: boolean }) => ({
      anchor_date: '2031-06-15',
      changed: [OWNER, NOON, EVENING],
      unchanged: [],
      first_day: { [OWNER]: '2031-06-15', [NOON]: '2031-06-15', [EVENING]: '2031-06-15' },
      removed_doses: [],
      dry_run: !!body.dry_run,
    }));
    const user = openEdit(roster[2]);
    await user.click(whenRow());
    fireEvent.change(document.getElementById('recurrence_end_date') as HTMLInputElement, {
      target: { value: '2099-03-31' },
    });
    await addPreset(user, 'bedtime');
    await save(user);
    const ask = await askDialog();
    await user.click(within(ask).getByRole('button', { name: /^Only/ }));
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    expect(mutateCreate.mock.calls[0][0].scheduled_date).not.toBe('2031-06-15');
  });

  it('N: an "All" answer does not force the server anchor on the added time (the server lines it up)', async () => {
    scheduleApi.mockImplementation(async (_c: string, _id: string, body: { dry_run?: boolean }) => ({
      anchor_date: '2031-06-15',
      changed: [OWNER, NOON, EVENING],
      unchanged: [],
      first_day: { [OWNER]: '2031-06-15', [NOON]: '2031-06-15', [EVENING]: '2031-06-15' },
      removed_doses: [],
      dry_run: !!body.dry_run,
    }));
    const user = openEdit(roster[2]);
    await user.click(whenRow());
    await user.click(screen.getByTestId('repeat-custom'));
    await user.click(screen.getByRole('radio', { name: 'Every other day' }));
    await addPreset(user, 'bedtime');
    await save(user);
    const ask = await askDialog();
    await user.click(within(ask).getByRole('button', { name: /^All/ }));
    await waitFor(() => expect(mutateCreate).toHaveBeenCalledTimes(1));
    expect(mutateCreate.mock.calls[0][0].scheduled_date).not.toBe('2031-06-15');
  });

  it('P: the event fires with enums and counts only', async () => {
    const event = vi.spyOn(Analytics, 'medicationScheduleChanged').mockImplementation(() => {});
    const user = openEdit();
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    await save(user);
    const ask = await askDialog();
    await user.click(within(ask).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(event).toHaveBeenCalledTimes(1));
    expect(event.mock.calls[0][0]).toEqual({
      scope: 'all',
      ruleKind: 'weekly',
      timesChanged: 3,
      timesAdded: 0,
      hasEndDate: false,
    });
    expect(event.mock.calls[0][0]).not.toHaveProperty('circleId');
  });

  it('N: the sent analytics payload has no circle_id', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const spyCap = vi.spyOn(Analytics, 'medicationScheduleChanged');
    const user = openEdit();
    await user.click(whenRow());
    await user.click(screen.getByRole('radio', { name: 'Every week' }));
    await save(user);
    const ask = await askDialog();
    await user.click(within(ask).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(spyCap).toHaveBeenCalledTimes(1));
    sent.push(spyCap.mock.calls[0][0] as unknown as Record<string, unknown>);
    expect(JSON.stringify(sent)).not.toMatch(/circle/i);
    spyCap.mockRestore();
  });

  it('P: reactivate, discontinue, then the edit: the planned requests in the fixed order', async () => {
    roster = [...linked(), stoppedNine()];
    const user = openEdit(roster[2]);
    await discontinue(user, '12:00 PM');
    await addPreset(user, 'bedtime');
    await save(user);
    await waitFor(() => expect(setStatus).toHaveBeenCalledTimes(2));
    expect(setStatus.mock.calls).toEqual([
      [CIRCLE_ID, NINE, false, 'series'],
      [CIRCLE_ID, NOON, true, 'series'],
    ]);
    const [back, stop] = setStatus.mock.invocationCallOrder;
    expect(back).toBeLessThan(stop);
    await waitFor(() => expect(mutateUpdate).toHaveBeenCalled());
    expect(stop).toBeLessThan(mutateUpdate.mock.invocationCallOrder[0]);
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
    await waitFor(() => expect(upload.mock.calls.map((c) => c[1])).toEqual([OWNER, NOON, EVENING]));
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
