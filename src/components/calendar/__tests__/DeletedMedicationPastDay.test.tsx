import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import type { CalendarEvent } from '@/api/calendarEvents';
import { Analytics } from '@/lib/analytics';
import { EventDetailModal } from '../EventDetailModal';
import { DayView } from '../DayView';

// 1.4.6 H17f: a deleted medication's kept past day: "Deleted" pill, read-only, notes shown not written.

const { notesPanelSpy } = vi.hoisted(() => ({ notesPanelSpy: vi.fn() }));
vi.mock('../EventNotesPanel', () => ({
  EventNotesPanel: (props: { readOnly?: boolean }) => {
    notesPanelSpy(props);
    return <h3>Notes</h3>;
  },
}));
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));

const TZ = 'America/Chicago';
function med(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'ev-1',
    circle_id: 'circle-1',
    event_type: 'medication',
    title: 'Metformin',
    medication_name: 'Metformin',
    medication_dosage: '500 mg',
    scheduled_date: '2020-06-12',
    scheduled_time: '08:00:00',
    deleted: true,
    created_at: '2020-06-01T00:00:00Z',
    updated_at: '2020-06-01T00:00:00Z',
    ...over,
  };
}
const taken = { id: 'c1', status: 'taken', confirmed_at: '2020-06-12T13:04:00Z' } as unknown as CalendarEvent['confirmation'];

let opened: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  notesPanelSpy.mockClear();
  vi.clearAllMocks();
  opened = vi.spyOn(Analytics, 'deletedMedicationPastDoseOpened');
});

describe('deleted medication detail (read-only)', () => {
  it('P "Deleted" replaces "Inactive", the shared hint shows, notes panel is read-only, no actions', () => {
    const editActions = <button type="button">Edit actions</button>;
    render(
      <EventDetailModal event={med({ confirmation: taken })} careRecipientTimezone={TZ} canEdit editActions={editActions} onClose={vi.fn()} />
    );
    expect(screen.getByText('Deleted')).toBeInTheDocument();
    expect(screen.queryByText('Inactive')).not.toBeInTheDocument();
    expect(screen.getByTestId('deleted-med-note')).toHaveTextContent('Kept for reference. Reminders are off.');
    expect(notesPanelSpy).toHaveBeenCalledWith(expect.objectContaining({ readOnly: true }));
    expect(screen.queryByText('Edit actions')).not.toBeInTheDocument();
  });

  it('P opening it fires deleted_medication_past_dose_opened with the status enum only', () => {
    const { unmount } = render(<EventDetailModal event={med({ confirmation: taken })} careRecipientTimezone={TZ} onClose={vi.fn()} />);
    expect(opened).toHaveBeenCalledWith({ status: 'taken' });
    unmount();
    render(<EventDetailModal event={med()} careRecipientTimezone={TZ} onClose={vi.fn()} />);
    expect(opened).toHaveBeenLastCalledWith({ status: 'not_marked' });
    expect(JSON.stringify(opened.mock.calls)).not.toContain('ev-1');
    expect(JSON.stringify(opened.mock.calls)).not.toContain('Metformin');
  });

  it('N a normal medication keeps its actions, writable notes and fires nothing', () => {
    const editActions = <button type="button">Edit actions</button>;
    render(
      <EventDetailModal event={med({ deleted: undefined })} careRecipientTimezone={TZ} canEdit editActions={editActions} onClose={vi.fn()} />
    );
    expect(screen.getByText('Edit actions')).toBeInTheDocument();
    expect(screen.queryByTestId('deleted-med-note')).not.toBeInTheDocument();
    expect(notesPanelSpy).toHaveBeenCalledWith(expect.objectContaining({ readOnly: false }));
    expect(opened).not.toHaveBeenCalled();
  });

  it('N an inactive (discontinued) medication still says "Inactive", not "Deleted"', () => {
    render(<EventDetailModal event={med({ deleted: undefined, discontinued_at: '2020-06-20T00:00:00Z' })} careRecipientTimezone={TZ} onClose={vi.fn()} />);
    expect(screen.getByText('Inactive')).toBeInTheDocument();
    expect(screen.queryByText('Deleted')).not.toBeInTheDocument();
  });
});

describe('deleted medication in the day list', () => {
  const noop = vi.fn();
  it('P the row says Deleted + Not marked, never Overdue, and opens the read-only detail', async () => {
    const user = userEvent.setup();
    const onEventClick = vi.fn();
    render(
      <DayView
        date="2020-06-12"
        events={[med()]}
        asNeeded={[]}
        timezone={TZ}
        onEventClick={onEventClick}
        onAsNeededOpen={noop}
        onPrev={noop}
        onNext={noop}
        onToday={noop}
      />
    );
    const row = screen.getByTestId('day-event');
    expect(row).toHaveTextContent('Deleted');
    expect(row).toHaveTextContent('Not marked');
    expect(row).not.toHaveTextContent(/overdue/i);
    expect(row).not.toHaveTextContent('Inactive');
    await user.click(row);
    expect(onEventClick).toHaveBeenCalled();
  });
});
