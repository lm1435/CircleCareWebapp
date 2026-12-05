import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import { Analytics } from '@/lib/analytics';
import type { CalendarEvent } from '@/api/calendarEvents';
import { DiscontinueMedDialog } from '../DiscontinueMedDialog';
import { DeleteEventDialog } from '../DeleteEventDialog';

// STOP, RESTART, DELETE: THE APP ASKS, THE CUSTOMER DECIDES (owner decision 2026-12-03,
// docs/medication-rules.md). Same cases on mobile. The requests are the normal per-row ones:
// medication-status `scope: 'series'` per root, and DELETE of the series with no scope.

const CIRCLE = 'circle-1';
const setStatus = vi.fn();
const deleteApi = vi.fn();
const mutateDelete = vi.fn();
const showToast = vi.fn();

interface RosterState {
  data?: CalendarEvent[];
  isError?: boolean;
  isFetching?: boolean;
  fetchStatus?: 'idle' | 'fetching' | 'paused';
}
let rosterState: RosterState = {};

vi.mock('@/api/calendarEvents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/calendarEvents')>();
  return {
    ...actual,
    setMedicationStatus: (...args: unknown[]) => setStatus(...args),
    deleteEvent: (...args: unknown[]) => deleteApi(...args),
  };
});
vi.mock('@/hooks/useCalendarEvents', () => ({
  useDeleteEvent: () => ({ mutateAsync: mutateDelete, isPending: false }),
  useMedicationRoster: () => ({ ...rosterState, events: rosterState.data ?? [] }),
}));
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast }) };
});

const row = (id: string, over: Partial<CalendarEvent> = {}): CalendarEvent =>
  ({
    id,
    circle_id: CIRCLE,
    event_type: 'medication',
    title: 'Ibuprofen',
    medication_name: 'Ibuprofen',
    medication_dosage: '300mg',
    scheduled_date: '2026-12-01',
    scheduled_time: '08:00:00',
    recurrence_rule: 'daily',
    parent_event_id: null,
    discontinued_at: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...over,
  }) as CalendarEvent;

const main = row('main');
const noon = row('noon', { scheduled_time: '12:00:00', refill_group_id: 'main' });
const evening = row('evening', { scheduled_time: '18:00:00', refill_group_id: 'main' });
const group = [main, noon, evening];

function openDiscontinue(event: CalendarEvent, roster: CalendarEvent[] = group, groupInactive?: boolean) {
  rosterState = { data: roster, fetchStatus: 'idle' };
  const onClose = vi.fn();
  const onChanged = vi.fn();
  render(
    <DiscontinueMedDialog
      circleId={CIRCLE}
      event={event}
      events={roster}
      groupInactive={groupInactive}
      surface="meds_tab"
      timezone="America/Denver"
      onClose={onClose}
      onChanged={onChanged}
    />
  );
  return { onClose, onChanged };
}

function openDelete(event: CalendarEvent, roster: CalendarEvent[] = group, doseScoped = false) {
  rosterState = { data: roster, fetchStatus: 'idle' };
  const onClose = vi.fn();
  const onDeleted = vi.fn();
  render(
    <DeleteEventDialog
      circleId={CIRCLE}
      event={event}
      events={roster}
      surface="meds_tab"
      doseScoped={doseScoped}
      timezone="America/Denver"
      onClose={onClose}
      onDeleted={onDeleted}
    />
  );
  return { onClose, onDeleted };
}

beforeEach(() => {
  vi.clearAllMocks();
  setStatus.mockResolvedValue({ discontinued: true, affected_count: 1, series_count: 1 });
  deleteApi.mockResolvedValue({ historyKept: false });
  mutateDelete.mockResolvedValue(undefined);
  rosterState = {};
});

const chips = (el: HTMLElement = screen.getByRole('dialog')): (string | null)[] =>
  within(el).getAllByRole('listitem').map((li) => li.textContent);

describe('Discontinue: the question', () => {
  it('P: "All 3 times" sends one series-scoped request per time, names the other times, and reports 3', async () => {
    const user = userEvent.setup();
    const choice = vi.spyOn(Analytics, 'medicationLinkedChoice');
    const stopped = vi.spyOn(Analytics, 'medicationDiscontinued');
    const { onClose, onChanged } = openDiscontinue(noon);

    expect(screen.getByText('Discontinue all 3 times?')).toBeInTheDocument();
    expect(screen.getByText('This can apply to 3 times of Ibuprofen:')).toBeInTheDocument();
    // Counts agree with the title and the button; the opened time is marked; no chip wraps inside.
    expect(chips()).toEqual(['8:00 AM', '12:00 PM· this one', '6:00 PM']);
    for (const li of screen.getAllByRole('listitem')) expect(li.className).toContain('whitespace-nowrap');
    expect(screen.queryByText(/also taken/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'All 3 times' }));

    await waitFor(() => expect(setStatus).toHaveBeenCalledTimes(3));
    expect(setStatus.mock.calls.map((c) => [c[1], c[2], c[3]])).toEqual([
      ['noon', true, 'series'],
      ['main', true, 'series'],
      ['evening', true, 'series'],
    ]);
    expect(deleteApi).not.toHaveBeenCalled();
    expect(choice).toHaveBeenCalledWith({ action: 'stop', choice: 'all', total: 3 });
    expect(stopped).toHaveBeenCalledWith(CIRCLE, expect.objectContaining({ seriesCount: 3 }));
    expect(showToast).toHaveBeenCalledWith('Medication discontinued', 'success');
    expect(onChanged).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('P: "Only 12:00 PM" sends ONE request, for that time, and never breaks the link', async () => {
    const user = userEvent.setup();
    const choice = vi.spyOn(Analytics, 'medicationLinkedChoice');
    openDiscontinue(noon);
    await user.click(screen.getByRole('button', { name: 'Only 12:00 PM' }));
    await waitFor(() => expect(setStatus).toHaveBeenCalledTimes(1));
    expect(setStatus).toHaveBeenCalledWith(CIRCLE, 'noon', true, 'series');
    expect(choice).toHaveBeenCalledWith({ action: 'stop', choice: 'one', total: 3 });
  });

  it('P: Reactivate asks the same question and sends discontinued=false per time', async () => {
    const user = userEvent.setup();
    const stoppedGroup = group.map((r) => ({ ...r, discontinued_at: '2026-12-02T00:00:00Z' }));
    openDiscontinue(stoppedGroup[1], stoppedGroup);
    expect(screen.getByText('Reactivate all 3 times?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(setStatus).toHaveBeenCalledTimes(3));
    expect(setStatus.mock.calls.every((c) => c[2] === false && c[3] === 'series')).toBe(true);
  });

  it('N: closing the question (X) sends NOTHING and records "dismissed"', async () => {
    const user = userEvent.setup();
    const choice = vi.spyOn(Analytics, 'medicationLinkedChoice');
    const { onClose } = openDiscontinue(noon);
    await user.click(screen.getByTestId('confirm-dialog-close'));
    expect(onClose).toHaveBeenCalled();
    expect(setStatus).not.toHaveBeenCalled();
    expect(deleteApi).not.toHaveBeenCalled();
    expect(choice).toHaveBeenCalledWith({ action: 'stop', choice: 'dismissed', total: 3 });
  });

  it('N: a different-dose linked time and a separately added twin are never asked about or touched', async () => {
    const user = userEvent.setup();
    const bigger = row('big', { scheduled_time: '12:00:00', refill_group_id: 'main', medication_dosage: '1300mg' });
    const twin = row('twin', { scheduled_time: '20:00:00' });
    openDiscontinue(main, [main, bigger, twin]);
    // No question: the single-time confirm for this one time.
    expect(screen.queryByText(/also taken at/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discontinue' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discontinue' }));
    await waitFor(() => expect(setStatus).toHaveBeenCalledTimes(1));
    expect(setStatus).toHaveBeenCalledWith(CIRCLE, 'main', true, 'series');
  });

  it('N: with a linked time of a DIFFERENT dose, the lead never claims the listed times are all ("is taken at")', () => {
    const bigger = row('big', { scheduled_time: '21:00:00', refill_group_id: 'main', medication_dosage: '1300mg' });
    openDiscontinue(main, [main, noon, bigger]);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('This can apply to 2 times of Ibuprofen:');
    expect(dialog).not.toHaveTextContent('is taken at');
    expect(chips()).toEqual(['8:00 AM· this one', '12:00 PM']);
  });

  it('N: a linked time in another state (already stopped) is not asked about', () => {
    const stoppedNoon = { ...noon, discontinued_at: '2026-12-02T00:00:00Z' };
    openDiscontinue(main, [main, stoppedNoon, evening]);
    // 8:00 AM and 6:00 PM are live, 12:00 PM is stopped: the question names only 6:00 PM.
    expect(screen.getByText('This can apply to 2 times of Ibuprofen:')).toBeInTheDocument();
    expect(chips()).toEqual(['8:00 AM· this one', '6:00 PM']);
  });

  it('N: roster failed = the plain message and a DISABLED confirm; nothing is guessed or sent', async () => {
    rosterState = { isError: true };
    render(
      <DiscontinueMedDialog circleId={CIRCLE} event={noon} surface="meds_tab" onClose={vi.fn()} />
    );
    expect(screen.getByTestId('linked-roster-failed')).toHaveTextContent(
      "Couldn't check this medication's other times."
    );
    expect(screen.getByRole('button', { name: 'Discontinue' })).toBeDisabled();
    expect(setStatus).not.toHaveBeenCalled();
  });

  it('N: the med is not in the roster = rosterFailed, disabled', () => {
    rosterState = { data: [row('other-med', { medication_name: 'Aspirin' })], fetchStatus: 'idle' };
    render(<DiscontinueMedDialog circleId={CIRCLE} event={noon} surface="meds_tab" onClose={vi.fn()} />);
    expect(screen.getByTestId('linked-roster-failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discontinue' })).toBeDisabled();
  });

  it('N: while the roster loads: a spinner, confirm disabled, nothing sent', () => {
    rosterState = { data: group, isFetching: true, fetchStatus: 'fetching' };
    render(<DiscontinueMedDialog circleId={CIRCLE} event={noon} surface="meds_tab" onClose={vi.fn()} />);
    expect(screen.getByTestId('linked-action-loading')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discontinue' })).toBeDisabled();
    expect(setStatus).not.toHaveBeenCalled();
  });

  it('P: one failed time is named, the error toast offers Retry, and Retry resends ONLY that time', async () => {
    const user = userEvent.setup();
    const failedEvent = vi.spyOn(Analytics, 'medicationLinkedEditFailed');
    let eveningTries = 0;
    setStatus.mockImplementation((_c: string, rootId: string) =>
      rootId === 'evening' && ++eveningTries === 1
        ? Promise.reject(new Error('boom'))
        : Promise.resolve({ series_count: 1 })
    );
    openDiscontinue(noon);
    await user.click(screen.getByRole('button', { name: 'All 3 times' }));

    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        'Done, except for 6:00 PM. Those times did not change.',
        'error',
        expect.objectContaining({ label: 'Retry' })
      )
    );
    expect(failedEvent).toHaveBeenCalledWith({ failed: 1, total: 3 });
    expect(showToast).not.toHaveBeenCalledWith('Medication discontinued', 'success');
    setStatus.mockClear();

    const retry = showToast.mock.calls.find((c) => c[1] === 'error')![2] as { onClick: () => void };
    retry.onClick();
    await waitFor(() => expect(setStatus).toHaveBeenCalledTimes(1));
    expect(setStatus).toHaveBeenCalledWith(CIRCLE, 'evening', true, 'series');
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Medication discontinued', 'success'));
  });
});

describe('Delete (Meds page card): the question', () => {
  it('P: "All 3 times" on the whole group is ONE delete of the main row, with no scope and no date', async () => {
    const user = userEvent.setup();
    const choice = vi.spyOn(Analytics, 'medicationLinkedChoice');
    const deleted = vi.spyOn(Analytics, 'medicationDeleted');
    const { onDeleted } = openDelete(evening);
    expect(screen.getByText('Delete all 3 times?')).toBeInTheDocument();
    expect(screen.queryByTestId('linked-main-kept')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(deleteApi).toHaveBeenCalledTimes(1));
    expect(deleteApi).toHaveBeenCalledWith(CIRCLE, 'main');
    expect(setStatus).not.toHaveBeenCalled();
    expect(mutateDelete).not.toHaveBeenCalled();
    expect(choice).toHaveBeenCalledWith({ action: 'delete', choice: 'all', total: 3 });
    expect(deleted).toHaveBeenCalledWith(CIRCLE, expect.objectContaining({ surface: 'meds_tab' }));
    expect(onDeleted).toHaveBeenCalledWith('all');
  });

  it('N: "Only" on the MAIN time discontinues it (never deletes it) and the dialog says it moves to Inactive', async () => {
    const user = userEvent.setup();
    openDelete(main);
    // The line names the choice it belongs to: "All 3 times" deletes everything, only "Only" keeps 8:00 AM.
    expect(screen.getByTestId('linked-main-kept')).toHaveTextContent(
      'If you choose Only 8:00 AM, it moves to Inactive instead of being deleted'
    );
    await user.click(screen.getByRole('button', { name: 'Only 8:00 AM' }));
    await waitFor(() => expect(setStatus).toHaveBeenCalledTimes(1));
    expect(setStatus).toHaveBeenCalledWith(CIRCLE, 'main', true, 'series');
    expect(deleteApi).not.toHaveBeenCalled();
  });

  it('P: "Only" on a non-main time deletes just that series; no Inactive line', async () => {
    const user = userEvent.setup();
    openDelete(noon);
    expect(screen.queryByTestId('linked-main-kept')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Only 12:00 PM' }));
    await waitFor(() => expect(deleteApi).toHaveBeenCalledTimes(1));
    expect(deleteApi).toHaveBeenCalledWith(CIRCLE, 'noon');
    expect(setStatus).not.toHaveBeenCalled();
  });

  it('N: "All" when a different-dose time is also linked deletes the others but only STOPS the main row', async () => {
    const user = userEvent.setup();
    const bigger = row('big', { scheduled_time: '22:00:00', refill_group_id: 'main', medication_dosage: '1300mg' });
    openDelete(noon, [main, noon, evening, bigger]);
    expect(screen.getByTestId('linked-main-kept')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(deleteApi).toHaveBeenCalledTimes(2));
    expect(deleteApi.mock.calls.map((c) => c[1]).sort()).toEqual(['evening', 'noon']);
    expect(setStatus).toHaveBeenCalledWith(CIRCLE, 'main', true, 'series');
    // the different-dose time is never touched
    expect([...deleteApi.mock.calls, ...setStatus.mock.calls].some((c) => c[1] === 'big')).toBe(false);
  });

  it('N: a lone time (no other linked time) with a different-dose sibling: single confirm, never asked', async () => {
    const user = userEvent.setup();
    const bigger = row('big', { scheduled_time: '12:00:00', refill_group_id: 'main', medication_dosage: '1300mg' });
    openDelete(main, [main, bigger]);
    expect(screen.queryByText(/also taken at/)).not.toBeInTheDocument();
    // main row with a stay-behind linked time: it is stopped, not deleted, and the line says so
    expect(screen.getByTestId('linked-main-kept')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(setStatus).toHaveBeenCalledTimes(1));
    expect(setStatus).toHaveBeenCalledWith(CIRCLE, 'main', true, 'series');
    expect(deleteApi).not.toHaveBeenCalled();
  });

  it('N: closing the delete question sends nothing', async () => {
    const user = userEvent.setup();
    const choice = vi.spyOn(Analytics, 'medicationLinkedChoice');
    const { onClose } = openDelete(noon);
    await user.click(screen.getByTestId('confirm-dialog-close'));
    expect(onClose).toHaveBeenCalled();
    expect(deleteApi).not.toHaveBeenCalled();
    expect(setStatus).not.toHaveBeenCalled();
    expect(choice).toHaveBeenCalledWith({ action: 'delete', choice: 'dismissed', total: 3 });
  });

  it('P: one time only: the single-time confirm, one DELETE of that series', async () => {
    const user = userEvent.setup();
    const solo = row('solo', { scheduled_time: '09:00:00' });
    openDelete(solo, [solo]);
    expect(screen.queryByText(/also taken at/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteApi).toHaveBeenCalledWith(CIRCLE, 'solo'));
  });

  it('N: roster failed = disabled Delete and the plain message', () => {
    rosterState = { isError: true };
    render(<DeleteEventDialog circleId={CIRCLE} event={noon} surface="meds_tab" doseScoped={false} onClose={vi.fn()} />);
    expect(screen.getByTestId('linked-roster-failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
  });

  it('P: a failed delete names the time and Retry resends only it', async () => {
    const user = userEvent.setup();
    let eveningTries = 0;
    deleteApi.mockImplementation((_c: string, rootId: string) =>
      rootId === 'evening' && ++eveningTries === 1
        ? Promise.reject(new Error('boom'))
        : Promise.resolve({ historyKept: false })
    );
    openDelete(noon, [main, noon, evening, row('big', { refill_group_id: 'main', medication_dosage: '1300mg' })]);
    await user.click(screen.getByRole('button', { name: 'All 3 times' }));
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        'Done, except for 6:00 PM. Those times did not change.',
        'error',
        expect.objectContaining({ label: 'Retry' })
      )
    );
    deleteApi.mockClear();
    (showToast.mock.calls.find((c) => c[1] === 'error')![2] as { onClick: () => void }).onClick();
    await waitFor(() => expect(deleteApi).toHaveBeenCalledTimes(1));
    expect(deleteApi).toHaveBeenCalledWith(CIRCLE, 'evening');
  });
});

describe('Calendar delete: "this and all future" from the MAIN time first day', () => {
  const occurrence = (date: string): CalendarEvent =>
    row(`main_${date}`, { parent_event_id: 'main', is_virtual: true, scheduled_date: date });

  it('P: on or before the first day the main time is discontinued instead, and the dialog says so', async () => {
    const user = userEvent.setup();
    openDelete(occurrence('2026-12-01'), group, true);
    await user.click(screen.getByRole('radio', { name: /future/i }));
    expect(screen.getByTestId('linked-main-kept')).toHaveTextContent('8:00 AM moves to Inactive');
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(setStatus).toHaveBeenCalledTimes(1));
    expect(setStatus).toHaveBeenCalledWith(CIRCLE, 'main', true, 'series');
    expect(mutateDelete).not.toHaveBeenCalled();
    expect(deleteApi).not.toHaveBeenCalled();
  });

  it('N: a later day is the normal scoped delete (future + date), no Inactive line', async () => {
    const user = userEvent.setup();
    openDelete(occurrence('2026-12-05'), group, true);
    await user.click(screen.getByRole('radio', { name: /future/i }));
    expect(screen.queryByTestId('linked-main-kept')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mutateDelete).toHaveBeenCalledTimes(1));
    expect(mutateDelete).toHaveBeenCalledWith({
      eventId: 'main',
      deleteScope: 'future',
      scheduledDate: '2026-12-05',
    });
    expect(setStatus).not.toHaveBeenCalled();
  });

  it('N: "This dose only" on the first day is unchanged', async () => {
    const user = userEvent.setup();
    openDelete(occurrence('2026-12-01'), group, true);
    expect(screen.queryByTestId('linked-main-kept')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mutateDelete).toHaveBeenCalledWith({
      eventId: 'main',
      deleteScope: 'single',
      scheduledDate: '2026-12-01',
    }));
    expect(setStatus).not.toHaveBeenCalled();
  });

  it('N: a NON-main time from its first day is the normal future delete (the server only cascades from main)', async () => {
    const user = userEvent.setup();
    openDelete(row('noon_2026-12-01', { parent_event_id: 'noon', is_virtual: true, refill_group_id: 'main', scheduled_time: '12:00:00' }), group, true);
    await user.click(screen.getByRole('radio', { name: /future/i }));
    expect(screen.queryByTestId('linked-main-kept')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mutateDelete).toHaveBeenCalledWith(expect.objectContaining({ eventId: 'noon', deleteScope: 'future' })));
  });
});

describe('Calendar delete of a ONE-DAY (non-recurring) medication', () => {
  const oneDay = (id: string, time: string, extra: Partial<CalendarEvent> = {}) =>
    row(id, { recurrence_rule: null, scheduled_time: time, ...extra });
  const dmain = oneDay('main', '08:00:00');
  const dnoon = oneDay('noon', '12:00:00', { refill_group_id: 'main' });

  it('N: deleting the MAIN time while another linked time stays discontinues it (a plain DELETE would remove both)', async () => {
    const user = userEvent.setup();
    openDelete(dmain, [dmain, dnoon], true);
    expect(screen.getByTestId('linked-main-kept')).toHaveTextContent('8:00 AM moves to Inactive');
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(setStatus).toHaveBeenCalledWith(CIRCLE, 'main', true, 'series'));
    expect(mutateDelete).not.toHaveBeenCalled();
    expect(deleteApi).not.toHaveBeenCalled();
  });

  it('P: deleting a NON-main time is the plain delete of that event, no Inactive line', async () => {
    const user = userEvent.setup();
    openDelete(dnoon, [dmain, dnoon], true);
    expect(screen.queryByTestId('linked-main-kept')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mutateDelete).toHaveBeenCalledWith({ eventId: 'noon' }));
    expect(setStatus).not.toHaveBeenCalled();
  });

  it('P: a main time with no other linked time is the plain delete', async () => {
    const user = userEvent.setup();
    openDelete(dmain, [dmain], true);
    expect(screen.queryByTestId('linked-main-kept')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mutateDelete).toHaveBeenCalledWith({ eventId: 'main' }));
  });
});

