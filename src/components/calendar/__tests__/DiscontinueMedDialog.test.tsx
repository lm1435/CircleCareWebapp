import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import type { CalendarEvent } from '@/api/calendarEvents';
import { DiscontinueMedDialog, type DiscontinueMedDialogProps } from '../DiscontinueMedDialog';

// The direction (discontinue / reactivate) and the single-time confirm. The question ("All times / Only this
// time") and its requests are in LinkedMedicationActions.test.tsx (owner decision 2026-12-03).

const setStatus = vi.fn();
interface RosterState {
  data?: CalendarEvent[];
  isError?: boolean;
  isFetching?: boolean;
  fetchStatus?: 'idle' | 'fetching' | 'paused';
}
let rosterState: RosterState = {};
/** Set by a test that wants the roster to DIFFER from the `events` prop. */
let rosterOverride: RosterState | null = null;

vi.mock('@/api/calendarEvents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/calendarEvents')>();
  return { ...actual, setMedicationStatus: (...args: unknown[]) => setStatus(...args) };
});
vi.mock('@/hooks/useCalendarEvents', () => ({
  useMedicationRoster: () => ({ ...rosterState, events: rosterState.data ?? [] }),
}));
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));
const showToast = vi.fn();
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast }) };
});

/** Unless a test set `rosterOverride`, the roster the query answers is the pool the test passed as `events`. */
function Dialog(props: DiscontinueMedDialogProps) {
  rosterState = rosterOverride ?? { data: props.events ?? [], fetchStatus: 'idle' };
  return <DiscontinueMedDialog {...props} />;
}

function makeMed(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'm-1',
    circle_id: 'circle-1',
    event_type: 'medication',
    title: 'Metformin',
    medication_name: 'Metformin',
    medication_dosage: '500mg',
    discontinued_at: null,
    parent_event_id: null,
    scheduled_date: '2026-07-29',
    scheduled_time: '08:00:00',
    created_at: '2026-06-01T00:00:00Z',
    updated_at: '2026-06-01T00:00:00Z',
    ...overrides,
  } as CalendarEvent;
}

beforeEach(() => {
  vi.clearAllMocks();
  setStatus.mockResolvedValue({ discontinued: true, affected_count: 1, series_count: 1 });
  rosterState = {};
  rosterOverride = null;
});

describe('DiscontinueMedDialog', () => {
  it('one time: the single-time confirm names the time and sends ONE series-scoped request', async () => {
    const user = userEvent.setup();
    const med = makeMed({ id: 'm-500' });
    const onClose = vi.fn();
    render(<Dialog circleId="circle-1" event={med} events={[med]} surface="calendar" onClose={onClose} />);
    expect(screen.getByText(/Discontinue Metformin 500mg at 8:00 AM\?/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discontinue' }));
    await waitFor(() => expect(setStatus).toHaveBeenCalledTimes(1));
    expect(setStatus).toHaveBeenCalledWith('circle-1', 'm-500', true, 'series');
    expect(showToast).toHaveBeenCalledWith('Medication discontinued', 'success');
    expect(onClose).toHaveBeenCalled();
  });

  it('sends the tapped event PARENT root', async () => {
    const user = userEvent.setup();
    const root = makeMed({ id: 'root-1' });
    const child = makeMed({ id: 'child-1', parent_event_id: 'root-1' });
    render(<Dialog circleId="circle-1" event={child} events={[root, child]} surface="calendar" onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Discontinue' }));
    await waitFor(() => expect(setStatus).toHaveBeenCalledWith('circle-1', 'root-1', true, 'series'));
  });

  it('groupInactive=false overrides a discontinued representative event — still offers Discontinue', () => {
    const rep = makeMed({ discontinued_at: '2026-07-01T00:00:00Z' });
    render(<Dialog circleId="circle-1" event={rep} events={[rep]} groupInactive={false} surface="meds_tab" onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Discontinue' })).toBeInTheDocument();
  });

  it('groupInactive=true overrides an active representative event — offers Reactivate', () => {
    const rep = makeMed();
    render(<Dialog circleId="circle-1" event={rep} events={[rep]} groupInactive surface="meds_tab" onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Reactivate' })).toBeInTheDocument();
  });

  it('falls back to event.discontinued_at when groupInactive is omitted (single-event callers)', () => {
    const stopped = makeMed({ discontinued_at: '2026-07-01T00:00:00Z' });
    render(<Dialog circleId="circle-1" event={stopped} events={[stopped]} surface="calendar" onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Reactivate' })).toBeInTheDocument();
  });

  it('reactivates a discontinued med with discontinued=false', async () => {
    const user = userEvent.setup();
    const stopped = makeMed({ id: 'm-stopped', discontinued_at: '2026-07-01T00:00:00Z' });
    render(<Dialog circleId="circle-1" event={stopped} events={[stopped]} surface="calendar" onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Reactivate' }));
    await waitFor(() => expect(setStatus).toHaveBeenCalledWith('circle-1', 'm-stopped', false, 'series'));
    expect(showToast).toHaveBeenCalledWith('Medication reactivated', 'success');
  });

  it('POSITIVE opened from the calendar with a sibling OUTSIDE the loaded window: the question still lists it', () => {
    const morning = makeMed({ id: 'am', medication_group_id: 'am' });
    const evening = makeMed({ id: 'pm', scheduled_time: '20:00:00', refill_group_id: 'am' });
    // The caller's window holds only the morning row; the COMPLETE roster holds both.
    rosterOverride = { data: [morning, evening], fetchStatus: 'idle' };
    render(<Dialog circleId="circle-1" event={morning} events={[morning]} surface="calendar" onClose={vi.fn()} />);
    expect(screen.getByText('This can apply to 2 times of Metformin:')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      expect.stringContaining('· this one'),
      '8:00 PM',
    ]);
  });

  it('NEGATIVE the `events` prop alone never supplies times: a failed roster says so and disables confirm', () => {
    const morning = makeMed({ id: 'am' });
    const evening = makeMed({ id: 'pm', scheduled_time: '20:00:00', refill_group_id: 'am' });
    rosterOverride = { isError: true };
    render(<Dialog circleId="circle-1" event={morning} events={[morning, evening]} surface="calendar" onClose={vi.fn()} />);
    expect(screen.getByTestId('linked-roster-failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discontinue' })).toBeDisabled();
  });
});
