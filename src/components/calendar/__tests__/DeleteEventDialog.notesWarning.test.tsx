import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import type { CalendarEvent } from '@/api/calendarEvents';
import { Analytics } from '@/lib/analytics';
import { DeleteEventDialog } from '../DeleteEventDialog';

// 1.4.6 (owner 12-05): appointment delete WARNS when visit notes would go (counts per choice), never blocks.

const CIRCLE_ID = 'circle-1';
const mutateDelete = vi.fn();
const getImpact = vi.fn();

vi.mock('@/hooks/useCalendarEvents', () => ({
  useDeleteEvent: () => ({ mutateAsync: mutateDelete, isPending: false }),
  useMedicationRoster: () => ({ events: [], data: [], fetchStatus: 'idle' }),
}));
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));
vi.mock('@/api/calendarEvents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/calendarEvents')>();
  return { ...actual, getDeleteImpact: (...a: unknown[]) => getImpact(...a) };
});
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast: vi.fn() }) };
});

function appt(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'ev-1',
    circle_id: CIRCLE_ID,
    event_type: 'appointment',
    title: 'Dr. Patel',
    scheduled_date: '2026-06-15',
    scheduled_time: '09:00:00',
    created_at: '2026-06-01T00:00:00Z',
    updated_at: '2026-06-01T00:00:00Z',
    ...over,
  };
}
const repeating = (over: Partial<CalendarEvent> = {}) => appt({ recurrence_rule: 'weekly', ...over });

let deleted: ReturnType<typeof vi.spyOn>;
let cancelled: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  mutateDelete.mockResolvedValue({ historyKept: false, keptPastDays: false });
  deleted = vi.spyOn(Analytics, 'appointmentDeleted');
  cancelled = vi.spyOn(Analytics, 'appointmentDeleteWarningCancelled');
});

function renderDialog(event: CalendarEvent, onClose = vi.fn()) {
  render(<DeleteEventDialog circleId={CIRCLE_ID} event={event} surface={null} onClose={onClose} />);
  return onClose;
}

describe('appointment delete warning', () => {
  it('P one-off with 1 note: one sentence, delete still sends no scope, event carries counts', async () => {
    const user = userEvent.setup();
    renderDialog(appt({ note_count: 1 }));
    expect(screen.getByTestId('delete-notes-warning')).toHaveTextContent(
      "It has 1 visit note. It'll be deleted too and won't appear in the doctor report."
    );
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mutateDelete).toHaveBeenCalledWith({ eventId: 'ev-1' }));
    expect(deleted).toHaveBeenCalledWith({ scope: 'one_off', hadNotes: true, noteCount: 1, warningShown: true });
    expect(getImpact).not.toHaveBeenCalled();
  });

  it('P one-off with 2 notes uses the plural sentence', () => {
    renderDialog(appt({ note_count: 2 }));
    expect(screen.getByTestId('delete-notes-warning')).toHaveTextContent('It has 2 visit notes. They\'ll be deleted too');
  });

  it('P repeating: one sentence plus a count per choice (from the server)', async () => {
    getImpact.mockImplementation((_c, _id, o: { deleteScope: string }) =>
      Promise.resolve(o.deleteScope === 'single' ? 1 : 3)
    );
    renderDialog(repeating());
    expect(await screen.findByTestId('delete-notes-warning')).toHaveTextContent(
      "Visit notes are deleted too and won't appear in the doctor report."
    );
    expect(screen.getByTestId('delete-notes-count-single')).toHaveTextContent('This appointment only1 note');
    expect(screen.getByTestId('delete-notes-count-future')).toHaveTextContent('This and all future appointments3 notes');
    expect(getImpact).toHaveBeenCalledWith(
      CIRCLE_ID,
      'ev-1',
      { deleteScope: 'future', scheduledDate: '2026-06-15' },
      expect.anything()
    );
  });

  it('P repeating, notes only on later dates: only the "future" line, and the event counts the chosen scope', async () => {
    const user = userEvent.setup();
    getImpact.mockImplementation((_c, _id, o: { deleteScope: string }) =>
      Promise.resolve(o.deleteScope === 'single' ? 0 : 2)
    );
    renderDialog(repeating());
    await screen.findByTestId('delete-notes-warning');
    expect(screen.queryByTestId('delete-notes-count-single')).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'This and all future appointments' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mutateDelete).toHaveBeenCalled());
    expect(deleted).toHaveBeenCalledWith({ scope: 'future', hadNotes: true, noteCount: 2, warningShown: true });
  });

  it('P cancelling a dialog that showed the warning is measured (boolean only)', async () => {
    const user = userEvent.setup();
    renderDialog(appt({ note_count: 1 }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(cancelled).toHaveBeenCalledWith({ repeating: false });
    expect(mutateDelete).not.toHaveBeenCalled();
  });

  it('N zero notes anywhere: no warning, event says warning_shown false, no cancel event', async () => {
    const user = userEvent.setup();
    getImpact.mockResolvedValue(0);
    renderDialog(repeating());
    await waitFor(() => expect(getImpact).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled());
    expect(screen.queryByTestId('delete-notes-warning')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleted).toHaveBeenCalledWith({ scope: 'single', hadNotes: false, noteCount: 0, warningShown: false }));
    expect(cancelled).not.toHaveBeenCalled();
  });

  it('N a one-off with no notes shows no warning and never asks the server', () => {
    renderDialog(appt());
    expect(screen.queryByTestId('delete-notes-warning')).not.toBeInTheDocument();
    expect(getImpact).not.toHaveBeenCalled();
  });

  it('N a task never warns and never asks, even with notes', () => {
    renderDialog(appt({ event_type: 'task', note_count: 4, recurrence_rule: 'weekly' }));
    expect(screen.queryByTestId('delete-notes-warning')).not.toBeInTheDocument();
    expect(getImpact).not.toHaveBeenCalled();
  });

  it('N count request failure still deletes: generic sentence, no counts, no block', async () => {
    const user = userEvent.setup();
    getImpact.mockRejectedValue(new Error('offline'));
    renderDialog(repeating());
    expect(await screen.findByTestId('delete-notes-warning')).toHaveTextContent(
      "Any visit notes are deleted too and won't appear in the doctor report."
    );
    expect(screen.queryByTestId('delete-notes-count-single')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(mutateDelete).toHaveBeenCalledWith({ eventId: 'ev-1', deleteScope: 'single', scheduledDate: '2026-06-15' })
    );
    expect(deleted).toHaveBeenCalledWith({ scope: 'single', hadNotes: false, noteCount: 0, warningShown: true });
  });

  it('N no id and no free text in either event', async () => {
    const user = userEvent.setup();
    renderDialog(appt({ note_count: 1, title: 'Secret clinic' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleted).toHaveBeenCalled());
    const sent = JSON.stringify([deleted.mock.calls, cancelled.mock.calls]);
    expect(sent).not.toContain('ev-1');
    expect(sent).not.toContain('circle-1');
    expect(sent).not.toContain('Secret');
  });
});
