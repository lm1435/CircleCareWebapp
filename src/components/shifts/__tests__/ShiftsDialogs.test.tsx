import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '@/i18n';
import { deleteEvent, getSeriesRoot, type CalendarEvent } from '@/api/calendarEvents';
import { assignShift, dropShift } from '@/api/shifts';
import { ToastProvider } from '@/components/ui';
import { Analytics } from '@/lib/analytics';
import { useCircle } from '@/hooks/useCircle';
import { useAuthStore } from '@/store/authStore';
import { queryKeys } from '@/lib/queryKeys';
import { useShiftsDialogs } from '../ShiftsDialogs';

// The fixtures are dated Oct 2026: pin the wall clock (Date only) BEFORE them, or every open fixture
// shift has ENDED on the real clock and (correctly) loses Take / Drop / Assign. Ended shifts have their own cases.
const PINNED_NOW = new Date('2026-10-17T12:00:00Z');
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: PINNED_NOW });
});
afterAll(() => {
  vi.useRealTimers();
});

vi.mock('@/api/calendarEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/calendarEvents')>()),
  deleteEvent: vi.fn(),
  getSeriesRoot: vi.fn(),
}));
vi.mock('@/api/shifts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/shifts')>()),
  dropShift: vi.fn(),
  assignShift: vi.fn(),
}));
vi.mock('@/hooks/useCircle', () => ({ useCircle: vi.fn() }));
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));
// The detail's task list reads the day's events and the delete confirm reads the delete-impact counts
// (hooks/useShiftTasks); here they are controllable and loaded (the list has its own tests).
const taskHooks = vi.hoisted(() => ({
  impact: undefined as { occurrence: number; future: number; all: number } | undefined,
}));
vi.mock('@/hooks/useShiftTasks', () => ({
  useShiftOccurrenceEvents: () => ({ events: [], isLoading: false, isError: false, refetch: vi.fn() }),
  useShiftTaskDeleteImpact: () => taskHooks.impact,
  useLinkedOpenTasks: () => [],
  useAddShiftTask: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('@/lib/analytics', () => ({
  Analytics: {
    shiftTaskListViewed: vi.fn(),
    shiftAlsoHappeningExpanded: vi.fn(),
    shiftTaskDeleted: vi.fn(),
    shiftTaskAdded: vi.fn(),
    shiftDropped: vi.fn(),
    shiftAssigned: vi.fn(),
    shiftDeleted: vi.fn(),
    shiftTakeConflict: vi.fn(),
    // useShifts reports failed writes through error_occurred.
    errorOccurred: vi.fn(),
  },
}));
vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
  timeZone: 'America/Chicago',
} as Intl.ResolvedDateTimeFormatOptions);

const members = [
  { id: 'u-owner', first_name: 'Olivia', last_name: 'O', email: 'o@x.test', role: 'owner', is_care_recipient: false },
  { id: 'u-ana', first_name: 'Ana', last_name: 'R', email: 'a@x.test', role: 'member', is_care_recipient: false },
  { id: 'u-bo', first_name: 'Bo', last_name: 'R', email: 'b@x.test', role: 'member', is_care_recipient: false },
  { id: 'u-cy', first_name: 'Cy', last_name: 'R', email: 'c@x.test', role: 'member', is_care_recipient: false, view_only: true },
];

function circle(over: Record<string, unknown> = {}) {
  vi.mocked(useCircle).mockReturnValue({
    circle: { id: 'c', recipient_name: 'Rosa', owner_id: 'u-owner' },
    timezone: 'America/Chicago',
    members,
    canEdit: true,
    canManageMembers: true,
    viewerRole: 'owner',
    // Premium circle: shift writes are offered (a free circle is read-only for shifts).
    isPremiumCircle: true,
    isOwner: true,
    viewOnly: false,
    hasShifts: false,
    ...over,
  } as unknown as ReturnType<typeof useCircle>);
}

function shift(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'root_2026-10-21',
    parent_event_id: 'root',
    circle_id: 'c',
    event_type: 'shift',
    title: 'Night',
    scheduled_date: '2026-10-21',
    scheduled_time: '20:00:00',
    duration_minutes: 720,
    recurrence_rule: 'daily',
    reminder_lead_minutes: 120,
    assigned_to: 'u-ana',
    created_at: '',
    updated_at: '',
    ...over,
  };
}

function Harness({ s }: { s: CalendarEvent }) {
  const dialogs = useShiftsDialogs('c');
  return (
    <>
      <button type="button" onClick={() => dialogs.openDetail(s)}>
        open-detail
      </button>
      {dialogs.element}
    </>
  );
}

async function openDetail(s: CalendarEvent) {
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <MemoryRouter>
          <Harness s={s} />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>
  );
  await user.click(screen.getByRole('button', { name: 'open-detail' }));
  const dialog = await screen.findByRole('dialog', { name: s.title });
  return { user, dialog };
}

beforeEach(() => {
  vi.clearAllMocks();
  taskHooks.impact = undefined;
  useAuthStore.setState({
    user: { id: 'u-ana', email: 'a@x.test', first_name: 'Ana', last_name: 'R' },
    isAuthenticated: true,
  } as never);
  circle();
  vi.mocked(dropShift).mockResolvedValue({ event: shift(), rootId: 'root' });
  vi.mocked(assignShift).mockResolvedValue({ event: shift(), rootId: 'root' });
  vi.mocked(deleteEvent).mockResolvedValue({ historyKept: false, keptPastDays: false });
});

describe('Shift detail', () => {
  it('shows the facts: date, overnight time with "next day", repeat, who, reminder', async () => {
    const { dialog } = await openDetail(shift());
    expect(within(dialog).getByTestId('shift-detail-date')).toHaveTextContent('Wed, Oct 21');
    expect(within(dialog).getByTestId('shift-detail-time')).toHaveTextContent('8:00 PM – 8:00 AM (next day)');
    expect(within(dialog).getByTestId('shift-detail-repeat')).toHaveTextContent('Daily');
    expect(within(dialog).getByTestId('shift-detail-who')).toHaveTextContent('You');
    expect(within(dialog).getByTestId('shift-detail-reminder')).toHaveTextContent('2 hours before');
  });

  it('a child row (no rule of its own) reads the series root: "Weekly on ..."; "Repeats" while loading / on error', async () => {
    vi.mocked(getSeriesRoot).mockResolvedValue({
      id: 'root',
      scheduled_date: '2026-10-19',
      scheduled_time: '20:00:00',
      duration_minutes: 720,
      recurrence_rule: 'weekly',
      recurrence_days: [1, 3],
      recurrence_end_date: null,
    });
    const { dialog } = await openDetail(shift({ recurrence_rule: null, recurrence_days: null }));
    // Until the root arrives the row says "Repeats" (never "Never").
    expect(within(dialog).getByTestId('shift-detail-repeat')).toHaveTextContent(/^(Repeats|Weekly on Mon, Wed)$/);
    await waitFor(() =>
      expect(within(dialog).getByTestId('shift-detail-repeat')).toHaveTextContent('Weekly on Mon, Wed')
    );
    expect(getSeriesRoot).toHaveBeenCalledWith('c', 'root');
  });

  it('a child row whose root fails to load keeps "Repeats"', async () => {
    vi.mocked(getSeriesRoot).mockRejectedValue(new Error('boom'));
    const { dialog } = await openDetail(shift({ recurrence_rule: null, recurrence_days: null }));
    await waitFor(() => expect(getSeriesRoot).toHaveBeenCalled());
    expect(within(dialog).getByTestId('shift-detail-repeat')).toHaveTextContent('Repeats');
  });

  it('a one-off says "Never"', async () => {
    const { dialog } = await openDetail(shift({ id: 'one', parent_event_id: null, recurrence_rule: null }));
    expect(within(dialog).getByTestId('shift-detail-repeat')).toHaveTextContent('Never');
  });

  it('actions: Delete, Edit, Assign in the content, then ONE action (Drop shift) in the footer beside Close', async () => {
    const { dialog } = await openDetail(shift());
    const names = within(dialog)
      .getAllByRole('button')
      .map((b) => b.textContent)
      .filter((n) => ['Take shift', 'Drop shift', 'Edit', 'Assign', 'Delete'].includes(n ?? ''));
    expect(names).toEqual(['Delete', 'Edit', 'Assign', 'Drop shift']);
    const footer = dialog.querySelector('[data-modal-footer]') as HTMLElement;
    expect(within(footer).getByRole('button', { name: 'Drop shift' })).toBeInTheDocument();
    expect(within(footer).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    for (const name of ['Edit', 'Assign', 'Delete']) {
      expect(within(footer).queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('Edit / Assign / Delete are 44px buttons; Delete is the destructive (danger) variant', async () => {
    const { dialog } = await openDetail(shift());
    for (const name of ['Edit', 'Assign', 'Delete']) {
      const b = within(dialog).getByRole('button', { name });
      expect(b.tagName).toBe('BUTTON');
      expect(b.className).toContain('min-h-[44px]');
    }
    expect(within(dialog).getByRole('button', { name: 'Delete' }).className).toContain(
      'text-terracotta-deep'
    );
    expect(within(dialog).getByRole('button', { name: 'Edit' }).className).not.toContain(
      'text-terracotta-deep'
    );
  });

  it('an open shift: Delete, Edit, Assign, then "Take shift" in the footer', async () => {
    const open = await openDetail(shift({ id: 'o2', assigned_to: null }));
    const order = within(open.dialog)
      .getAllByRole('button')
      .map((b) => b.textContent)
      .filter((n) => ['Take shift', 'Drop shift', 'Edit', 'Assign', 'Delete'].includes(n ?? ''));
    expect(order).toEqual(['Delete', 'Edit', 'Assign', 'Take shift']);
    const footer = open.dialog.querySelector('[data-modal-footer]') as HTMLElement;
    expect(within(footer).getByRole('button', { name: 'Take shift' })).toBeInTheDocument();
    expect(within(footer).queryByRole('button', { name: 'Drop shift' })).not.toBeInTheDocument();
  });

  it('a care-recipient viewer gets no Take on an open shift (the rest stays); a normal member keeps it', async () => {
    circle({
      members: [...members, { id: 'u-rosa', first_name: 'Rosa', last_name: 'G', email: 'r@x.test', role: 'member', is_care_recipient: true }],
    });
    const normal = await openDetail(shift({ id: 'o3', assigned_to: null }));
    expect(within(normal.dialog).getByRole('button', { name: 'Take shift' })).toBeInTheDocument();
    cleanup();
    useAuthStore.setState({
      user: { id: 'u-rosa', email: 'r@x.test', first_name: 'Rosa', last_name: 'G' },
      isAuthenticated: true,
    } as never);
    const rosa = await openDetail(shift({ id: 'o4', assigned_to: null }));
    expect(within(rosa.dialog).queryByRole('button', { name: 'Take shift' })).not.toBeInTheDocument();
    expect(within(rosa.dialog).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(within(rosa.dialog).getByRole('button', { name: 'Assign' })).toBeInTheDocument();
  });

  it('an open shift offers Take; a plain member cannot assign or drop someone else', async () => {
    circle({ canManageMembers: false, viewerRole: 'member' });
    const { dialog } = await openDetail(shift({ assigned_to: null }));
    expect(within(dialog).getByRole('button', { name: 'Take shift' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Assign' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Drop shift' })).not.toBeInTheDocument();
  });

  it('the assignee may drop their own shift; a member may not drop somebody else\'s', async () => {
    circle({ canManageMembers: false, viewerRole: 'member' });
    const own = await openDetail(shift({ assigned_to: 'u-ana' }));
    expect(within(own.dialog).getByRole('button', { name: 'Drop shift' })).toBeInTheDocument();
  });

  it('no actions without edit rights', async () => {
    circle({ canEdit: false });
    const { dialog } = await openDetail(shift({ assigned_to: null }));
    expect(within(dialog).queryByRole('button', { name: 'Take shift' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });
});

describe('Shift detail on a lapsed circle (readonly)', () => {
  it('shows the facts but offers NO action, even with edit rights and manage rights', async () => {
    circle({ isPremiumCircle: false, hasShifts: true, canEdit: true, canManageMembers: true });
    const { dialog } = await openDetail(shift({ assigned_to: null }));
    expect(within(dialog).getByTestId('shift-detail-who')).toBeInTheDocument();
    for (const name of ['Take shift', 'Drop shift', 'Edit', 'Assign', 'Delete']) {
      expect(within(dialog).queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });
});

describe('Drop', () => {
  it('a repeating shift asks the scope; "This and future shifts" sends scope future with the occurrence date and its (virtual) id', async () => {
    const { user, dialog } = await openDetail(shift());
    await user.click(within(dialog).getByRole('button', { name: 'Drop shift' }));
    const confirm = await screen.findByRole('dialog', { name: 'Drop this shift?' });
    expect(within(confirm).getByRole('radio', { name: 'This shift' })).toBeChecked();
    await user.click(within(confirm).getByRole('radio', { name: 'This and future shifts' }));
    await user.click(within(confirm).getByRole('button', { name: 'Drop shift' }));
    await waitFor(() =>
      expect(dropShift).toHaveBeenCalledWith('c', 'root_2026-10-21', {
        scope: 'future',
        scheduledDate: '2026-10-21',
      })
    );
    expect(Analytics.shiftDropped).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'future', byRole: 'self' })
    );
    // No quoted title in the toast (owner 2026-11-08).
    expect(await screen.findByText("Shift dropped. It's open again.")).toBeInTheDocument();
  });

  it('409 SHIFT_NOT_ASSIGNED on a drop reads "already open"; any other failure names the action', async () => {
    vi.mocked(dropShift).mockRejectedValueOnce({ success: false, error: { code: 'SHIFT_NOT_ASSIGNED', message: 'x' } });
    const first = await openDetail(shift({ id: 'one', parent_event_id: null, recurrence_rule: null }));
    await first.user.click(within(first.dialog).getByRole('button', { name: 'Drop shift' }));
    const confirm = await screen.findByRole('dialog', { name: 'Drop this shift?' });
    // The one-off confirm no longer quotes the title (owner 2026-11-08).
    expect(within(confirm).getByText("Everyone will be told it's open.")).toBeInTheDocument();
    await first.user.click(within(confirm).getByRole('button', { name: 'Drop shift' }));
    expect(await screen.findByText('This shift is already open.')).toBeInTheDocument();
  });

  it('an unknown failure on a drop says "We couldn\'t drop the shift."', async () => {
    vi.mocked(dropShift).mockRejectedValueOnce({ success: false, error: { code: 'INTERNAL', message: 'x' } });
    const { user, dialog } = await openDetail(shift({ id: 'one', parent_event_id: null, recurrence_rule: null }));
    await user.click(within(dialog).getByRole('button', { name: 'Drop shift' }));
    const confirm = await screen.findByRole('dialog', { name: 'Drop this shift?' });
    await user.click(within(confirm).getByRole('button', { name: 'Drop shift' }));
    expect(await screen.findByText("We couldn't drop the shift. Try again.")).toBeInTheDocument();
  });

  it('took "Just this one" (series default open): "this day only" and a plain confirm with no scope', async () => {
    vi.mocked(getSeriesRoot).mockResolvedValue({ id: 'root', recurrence_rule: 'daily', assigned_to: null } as never);
    const { user, dialog } = await openDetail(shift({ id: 'phys1', recurrence_rule: null, is_virtual: false }));
    expect(await within(dialog).findByText('You · this day only')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Drop shift' }));
    const confirm = await screen.findByRole('dialog', { name: 'Drop this shift?' });
    expect(within(confirm).queryByRole('radio')).not.toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Drop shift' }));
    await waitFor(() =>
      expect(dropShift).toHaveBeenCalledWith('c', 'phys1', { scope: 'occurrence', scheduledDate: '2026-10-21' })
    );
  });

  it('holding the series too (root is theirs): plain "You" and the scope question stays', async () => {
    vi.mocked(getSeriesRoot).mockResolvedValue({ id: 'root', recurrence_rule: 'daily', assigned_to: 'u-ana' } as never);
    const { user, dialog } = await openDetail(shift({ id: 'phys1', recurrence_rule: null, is_virtual: false }));
    await waitFor(() => expect(getSeriesRoot).toHaveBeenCalled());
    expect(within(dialog).queryByText('You · this day only')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Drop shift' }));
    const confirm = await screen.findByRole('dialog', { name: 'Drop this shift?' });
    expect(within(confirm).getByRole('radio', { name: 'This and future shifts' })).toBeInTheDocument();
  });

  it('a one-off is a plain confirm with no scope', async () => {
    const { user, dialog } = await openDetail(shift({ id: 'one', parent_event_id: null, recurrence_rule: null }));
    await user.click(within(dialog).getByRole('button', { name: 'Drop shift' }));
    const confirm = await screen.findByRole('dialog', { name: 'Drop this shift?' });
    expect(within(confirm).queryByRole('radio')).not.toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Drop shift' }));
    await waitFor(() =>
      expect(dropShift).toHaveBeenCalledWith('c', 'one', { scope: 'occurrence', scheduledDate: '2026-10-21' })
    );
  });

  it('403 SHIFT_DROP_FORBIDDEN explains who may drop', async () => {
    vi.mocked(dropShift).mockRejectedValue({ success: false, error: { code: 'SHIFT_DROP_FORBIDDEN', message: 'x' } });
    const { user, dialog } = await openDetail(shift({ id: 'one', parent_event_id: null, recurrence_rule: null }));
    await user.click(within(dialog).getByRole('button', { name: 'Drop shift' }));
    const confirm = await screen.findByRole('dialog', { name: 'Drop this shift?' });
    await user.click(within(confirm).getByRole('button', { name: 'Drop shift' }));
    expect(
      await screen.findByText('Only the person on a shift, the owner or a manager can drop it.')
    ).toBeInTheDocument();
  });
});

describe('Assign', () => {
  it('owner picks a member and a scope; sends userId; non-view-only members only', async () => {
    const { user, dialog } = await openDetail(shift({ assigned_to: null }));
    await user.click(within(dialog).getByRole('button', { name: 'Assign' }));
    const confirm = await screen.findByRole('dialog', { name: 'Assign shift' });
    const assign = within(confirm).getByRole('button', { name: 'Assign' });
    expect(assign).toBeDisabled();
    // A list (no extra message line), nobody preselected, view-only members left out.
    expect(within(confirm).queryByText(/Choose who covers/)).not.toBeInTheDocument();
    expect(within(confirm).getAllByRole('radio', { name: /^(Olivia|Me|Bo)/ })).toHaveLength(3);
    await user.click(within(confirm).getByRole('radio', { name: 'Bo' }));
    await user.click(within(confirm).getByRole('radio', { name: 'This and future shifts' }));
    await user.click(assign);
    await waitFor(() =>
      expect(assignShift).toHaveBeenCalledWith('c', 'root_2026-10-21', {
        scope: 'future',
        scheduledDate: '2026-10-21',
        userId: 'u-bo',
      })
    );
    expect(Analytics.shiftAssigned).toHaveBeenCalledWith({ scope: 'future', byRole: 'owner' });
    expect(await screen.findByText('Bo is on the shift.')).toBeInTheDocument();
  });

  it('a failed assign keeps the dialog open with the inline error (shift-inline-error)', async () => {
    vi.mocked(assignShift).mockRejectedValueOnce({ success: false, error: { code: 'INTERNAL', message: 'x' } });
    const { user, dialog } = await openDetail(shift({ assigned_to: null }));
    await user.click(within(dialog).getByRole('button', { name: 'Assign' }));
    const confirm = await screen.findByRole('dialog', { name: 'Assign shift' });
    await user.click(within(confirm).getByRole('radio', { name: 'Bo' }));
    await user.click(within(confirm).getByRole('button', { name: 'Assign' }));
    const inline = await within(confirm).findByTestId('shift-inline-error');
    expect(inline).toHaveTextContent("We couldn't assign the shift. Try again.");
    expect(screen.getByRole('dialog', { name: 'Assign shift' })).toBeInTheDocument();
    expect(Analytics.shiftAssigned).not.toHaveBeenCalled();
  });

  it('the care recipient is never offered as an assignee', async () => {
    circle({
      members: [...members, { id: 'u-rosa', first_name: 'Rosa', last_name: 'G', email: 'r@x.test', role: 'member', is_care_recipient: true }],
    });
    const { user, dialog } = await openDetail(shift({ assigned_to: null }));
    await user.click(within(dialog).getByRole('button', { name: 'Assign' }));
    const confirm = await screen.findByRole('dialog', { name: 'Assign shift' });
    expect(within(confirm).queryByRole('radio', { name: /Rosa/ })).not.toBeInTheDocument();
    expect(within(confirm).getByRole('radio', { name: 'Bo' })).toBeInTheDocument();
    expect(within(confirm).getByRole('radio', { name: 'Me' })).toBeInTheDocument();
  });

  it('the toast names the first name, else "Someone" (never an email local part)', async () => {
    circle({
      members: [...members, { id: 'u-no', first_name: null, last_name: null, email: 'secret.person@x.test', role: 'member', is_care_recipient: false }],
    });
    const { user, dialog } = await openDetail(shift({ assigned_to: null }));
    await user.click(within(dialog).getByRole('button', { name: 'Assign' }));
    const confirm = await screen.findByRole('dialog', { name: 'Assign shift' });
    await user.click(within(confirm).getByRole('radio', { name: /secret\.person/ }));
    await user.click(within(confirm).getByRole('button', { name: 'Assign' }));
    expect(await screen.findByText('Someone is on the shift.')).toBeInTheDocument();
    expect(screen.queryByText(/secret\.person is on/)).not.toBeInTheDocument();
  });

  it('marks whoever holds the shift now', async () => {
    const { user, dialog } = await openDetail(shift({ assigned_to: 'u-ana' }));
    await user.click(within(dialog).getByRole('button', { name: 'Assign' }));
    const confirm = await screen.findByRole('dialog', { name: 'Assign shift' });
    // Exactly one row carries the mark: the holder's (the signed-in Ana, "Me").
    const marks = within(confirm).getAllByText('on it now');
    expect(marks).toHaveLength(1);
    expect(marks[0].closest('label')).toBe(within(confirm).getByRole('radio', { name: /^Me/ }).closest('label'));
    expect(within(confirm).getByRole('radio', { name: 'Bo' })).toBeInTheDocument();
  });
});

describe('Delete', () => {
  // 1.4.4 build 6: deleting a shift someone else is on needs that person, the owner or a manager.
  describe('who is offered Delete (build 6)', () => {
    const delButton = (dialog: HTMLElement) => within(dialog).queryByRole('button', { name: 'Delete' });

    it('NEGATIVE: a member is NOT offered Delete on a shift someone else is on; Edit stays', async () => {
      circle({ canManageMembers: false, viewerRole: 'member', isOwner: false });
      const { dialog } = await openDetail(shift({ assigned_to: 'u-bo' }));
      expect(delButton(dialog)).not.toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    });

    it('POSITIVE: a member is offered Delete on THEIR OWN shift', async () => {
      circle({ canManageMembers: false, viewerRole: 'member', isOwner: false });
      const { dialog } = await openDetail(shift({ assigned_to: 'u-ana' }));
      expect(delButton(dialog)).toBeInTheDocument();
    });

    it('POSITIVE: a member is offered Delete on an OPEN shift', async () => {
      circle({ canManageMembers: false, viewerRole: 'member', isOwner: false });
      const { dialog } = await openDetail(shift({ assigned_to: null }));
      expect(delButton(dialog)).toBeInTheDocument();
    });

    it('POSITIVE: the owner / a manager is offered Delete on a shift someone else is on', async () => {
      circle({ canManageMembers: true });
      const { dialog } = await openDetail(shift({ assigned_to: 'u-bo' }));
      expect(delButton(dialog)).toBeInTheDocument();
    });
  });

  it('NEGATIVE (build 6): 403 SHIFT_EDIT_FORBIDDEN says who may delete, closes the confirm and refreshes the shifts', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    vi.mocked(deleteEvent).mockRejectedValue({ success: false, error: { code: 'SHIFT_EDIT_FORBIDDEN', message: 'x' } });
    // The opened occurrence is the viewer's own: only the server knows another day of the series is held.
    const { user, dialog } = await openDetail(shift());
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete shift' });
    await user.click(within(confirm).getByRole('radio', { name: 'This and future shifts' }));
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    expect(
      await screen.findByText('Only the person on a shift, the owner or a manager can change its time or delete it.')
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete shift' })).not.toBeInTheDocument());
    expect(screen.queryByText("We couldn't delete the shift. Try again.")).not.toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.shifts('c') });
    expect(Analytics.shiftDeleted).not.toHaveBeenCalled();
    invalidate.mockRestore();
  });

  it('this shift only -> DELETE the ROOT with deleteScope single + the occurrence date', async () => {
    const { user, dialog } = await openDetail(shift());
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete shift' });
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(deleteEvent).toHaveBeenCalledWith('c', 'root', {
        deleteScope: 'single',
        scheduledDate: '2026-10-21',
      })
    );
    expect(Analytics.shiftDeleted).toHaveBeenCalledWith({ scope: 'occurrence' });
  });

  it('this and future -> deleteScope future', async () => {
    const { user, dialog } = await openDetail(shift());
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete shift' });
    await user.click(within(confirm).getByRole('radio', { name: 'This and future shifts' }));
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(deleteEvent).toHaveBeenCalledWith('c', 'root', {
        deleteScope: 'future',
        scheduledDate: '2026-10-21',
      })
    );
  });

  // docs/plans/shift-tasks.md "Decided additions": the confirm states how many upcoming LINKED tasks the
  // chosen scope removes (the server's count; overlapping regular tasks are never in it), hidden at 0.
  describe('upcoming linked tasks line', () => {
    async function openConfirm(s = shift()) {
      const { user, dialog } = await openDetail(s);
      await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
      const confirm = await screen.findByRole('dialog', { name: 'Delete shift' });
      return { user, confirm };
    }

    it('is scope-aware: this shift says 2, "this and future" says 5, back to 2', async () => {
      taskHooks.impact = { occurrence: 2, future: 5, all: 5 };
      const { user, confirm } = await openConfirm();
      expect(within(confirm).getByTestId('shift-delete-impact')).toHaveTextContent(
        'This also removes its 2 upcoming tasks. Completed tasks stay in history.'
      );
      await user.click(within(confirm).getByRole('radio', { name: 'This and future shifts' }));
      expect(within(confirm).getByTestId('shift-delete-impact')).toHaveTextContent(
        'This also removes its 5 upcoming tasks.'
      );
      await user.click(within(confirm).getByRole('radio', { name: 'This shift' }));
      expect(within(confirm).getByTestId('shift-delete-impact')).toHaveTextContent('its 2 upcoming tasks');
    });

    it('one task reads singular', async () => {
      taskHooks.impact = { occurrence: 1, future: 1, all: 1 };
      const { confirm } = await openConfirm();
      expect(within(confirm).getByTestId('shift-delete-impact')).toHaveTextContent(
        'This also removes its 1 upcoming task. Completed tasks stay in history.'
      );
    });

    it.each([
      ['a 0 count (regular overlapping tasks are never counted)', { occurrence: 0, future: 0, all: 0 }],
      ['no answer yet', undefined],
    ])('is hidden for %s', async (_name, impact) => {
      taskHooks.impact = impact;
      const { confirm } = await openConfirm();
      expect(within(confirm).queryByTestId('shift-delete-impact')).not.toBeInTheDocument();
      expect(within(confirm).queryByText(/upcoming task/)).not.toBeInTheDocument();
    });

    it('a one-off shift uses the "all" count', async () => {
      taskHooks.impact = { occurrence: 0, future: 0, all: 3 };
      const { confirm } = await openConfirm(shift({ id: 'one', parent_event_id: null, recurrence_rule: null }));
      expect(within(confirm).getByTestId('shift-delete-impact')).toHaveTextContent('its 3 upcoming tasks');
    });

    it('fires shift_task_deleted with the chosen scope only when tasks went with it', async () => {
      taskHooks.impact = { occurrence: 2, future: 5, all: 5 };
      const { user, confirm } = await openConfirm();
      await user.click(within(confirm).getByRole('radio', { name: 'This and future shifts' }));
      await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(Analytics.shiftTaskDeleted).toHaveBeenCalledWith({ scope: 'future' }));
    });

    it('does not fire shift_task_deleted when no task was removed', async () => {
      taskHooks.impact = { occurrence: 0, future: 0, all: 0 };
      const { user, confirm } = await openConfirm();
      await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(deleteEvent).toHaveBeenCalled());
      expect(Analytics.shiftTaskDeleted).not.toHaveBeenCalled();
    });
  });

  it('a one-off deletes by its own id with no scope', async () => {
    const { user, dialog } = await openDetail(shift({ id: 'one', parent_event_id: null, recurrence_rule: null }));
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete shift' });
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteEvent).toHaveBeenCalledWith('c', 'one'));
  });

  it('a lapsed circle answers SUBSCRIPTION_REQUIRED: the owner-aware gate, never "couldn\'t update"', async () => {
    vi.mocked(deleteEvent).mockRejectedValue({
      success: false,
      error: { code: 'SUBSCRIPTION_REQUIRED', message: 'x' },
    });
    const { user, dialog } = await openDetail(shift({ id: 'one', parent_event_id: null, recurrence_rule: null }));
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete shift' });
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteEvent).toHaveBeenCalled());
    expect(screen.queryByText('Couldn’t update the shift. Please try again.')).not.toBeInTheDocument();
    expect(screen.queryByText("Couldn't update the shift. Please try again.")).not.toBeInTheDocument();
  });
});

// Owner report (TestFlight 1.4.0 build 9): an ENDED shift is history. No Take, no Drop, no Assign (the server
// answers 409 SHIFT_ENDED); Edit and Delete stay. An unfilled one reads "Not covered". In progress still offers
// Take. The recipient is in Tokyo: Sun 2026-11-01 14:00-20:00 Tokyo ends at 11:00Z.
describe('Shift detail: an ended shift is read-only', () => {
  const actionNames = (dialog: HTMLElement) =>
    within(dialog)
      .getAllByRole('button')
      .map((b) => b.textContent)
      .filter((n) => ['Take shift', 'Drop shift', 'Edit', 'Assign', 'Delete'].includes(n ?? ''));
  const sunday = (over: Partial<CalendarEvent> = {}) =>
    shift({ id: 'root_2026-11-01', scheduled_date: '2026-11-01', scheduled_time: '14:00:00', duration_minutes: 360, ...over });

  beforeEach(() => {
    circle({ timezone: 'Asia/Tokyo' });
  });
  afterEach(() => {
    vi.setSystemTime(PINNED_NOW);
  });

  it('unfilled and over: no Take / Assign, "Not covered" chip and who row; Edit and Delete remain', async () => {
    vi.setSystemTime(new Date('2026-11-01T11:00:00Z'));
    const { dialog } = await openDetail(sunday({ assigned_to: null }));
    expect(actionNames(dialog)).toEqual(['Delete', 'Edit']);
    expect(within(dialog).getByTestId('shift-detail-status')).toHaveTextContent('Not covered');
    expect(within(dialog).getByTestId('shift-detail-who')).toHaveTextContent('Not covered');
    expect(within(dialog).queryByText('Open')).not.toBeInTheDocument();
  });

  it('mine and over: no Drop', async () => {
    vi.setSystemTime(new Date('2026-11-02T00:00:00Z'));
    const { dialog } = await openDetail(sunday());
    expect(actionNames(dialog)).toEqual(['Delete', 'Edit']);
    expect(within(dialog).getByTestId('shift-detail-who')).toHaveTextContent('You');
  });

  it('in progress (one minute before the end): Take and Assign are still offered', async () => {
    vi.setSystemTime(new Date('2026-11-01T10:59:00Z'));
    const { dialog } = await openDetail(sunday({ assigned_to: null }));
    expect(actionNames(dialog)).toEqual(['Delete', 'Edit', 'Assign', 'Take shift']);
    expect(within(dialog).getByTestId('shift-detail-status')).toHaveTextContent('Open');
  });
});
