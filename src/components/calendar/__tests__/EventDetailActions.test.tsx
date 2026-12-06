import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '@/i18n';
import type { CalendarEvent } from '@/api/calendarEvents';
import { Modal } from '@/components/ui';
import { EventDetailModal } from '../EventDetailModal';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { clickTwice, neverSettles } from '@/test/doubleSubmit';
import { EventDetailActions as RawEventDetailActions, type EventDetailActionsProps } from '../EventDetailActions';
import { apiClient } from '@/lib/api';
import { __resetWriteRetryForTests, hasWriteRetry } from '@/lib/writeRetryQueue';

// WA6 — after reactivate-for-edit succeeds, this component's OWN edit-guard
// and Discontinue/Reactivate label must reflect the new state immediately,
// without waiting on the parent to refresh its (possibly stale) `event`
// snapshot. Before the fix, `isDiscontinued` was derived only from
// `event.discontinued_at`, so a successful reactivate left the guard
// re-prompting "reactivate to edit" and the toggle button still reading
// "Reactivate" until the detail modal was closed and reopened.

const completeMutateAsync = vi.fn();
const statusMutateAsync = vi.fn();

vi.mock('@/hooks/useCalendarEvents', () => ({
  useCompleteEvent: () => ({ mutateAsync: completeMutateAsync, isPending: false }),
}));

// Reactivate-before-edit goes through the same dialog as Reactivate (owner decision 2026-12-03): the request is
// medication-status `scope: 'series'` per chosen time, and the roster says which other times are linked.
vi.mock('@/api/calendarEvents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/calendarEvents')>();
  return { ...actual, setMedicationStatus: (...args: unknown[]) => statusMutateAsync(...args) };
});
vi.mock('@/hooks/useHourCycle', () => ({ useHourCycle: () => '12h' }));
let rosterRows: CalendarEvent[] | null = null;
vi.mock('@/hooks/useMedicationRosterLookup', () => ({
  useMedicationRosterLookup: () => ({ roster: rosterRows, pending: false }),
}));

/** The roster holds the tapped medication's series root (plus any `extraRoster` a test sets). */
let extraRoster: CalendarEvent[] = [];
function EventDetailActions(props: EventDetailActionsProps) {
  const { event } = props;
  rosterRows = [
    event.parent_event_id
      ? ({ ...event, id: event.parent_event_id, parent_event_id: null } as CalendarEvent)
      : event,
    ...extraRoster,
  ];
  return <RawEventDetailActions {...props} />;
}

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn(() => Promise.resolve()) }),
}));

const medicationReactivated = vi.fn();
const medicationLinkedChoice = vi.fn();
vi.mock('@/lib/analytics', () => ({
  Analytics: {
    medicationReactivated: (...args: unknown[]) => medicationReactivated(...args),
    medicationLinkedChoice: (...args: unknown[]) => medicationLinkedChoice(...args),
    medicationLinkedEditFailed: vi.fn(),
    errorOccurred: vi.fn(),
  },
}));

const showToast = vi.fn();
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast }) };
});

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
    completed_at: null,
    created_at: '2026-06-01T00:00:00Z',
    updated_at: '2026-06-01T00:00:00Z',
    ...overrides,
  } as CalendarEvent;
}

beforeEach(() => {
  vi.clearAllMocks();
  // The medication-status mutation resolves the backend envelope's `data`, so
  // `series_count` (how many series roots the SERVER actually mutated) is what
  // the component reads for analytics — never a client-side count.
  statusMutateAsync.mockResolvedValue({ discontinued: false, affected_count: 1, series_count: 1 });
  completeMutateAsync.mockResolvedValue({});
  extraRoster = [];
});

// The i18next instance is shared across this file — a language switch must not
// leak into the English assertions above it.
afterEach(async () => {
  if (i18n.language !== 'en') await i18n.changeLanguage('en');
});

// Owner design pass 2026-11-08: every action (Edit, Discontinue/Reactivate, Delete, Skip dose,
// the one filled primary) is a VISIBLE standard button; there is no More menu any more. A task's
// primary reads "Done" (it was "Mark complete"); an appointment's keeps "Mark complete".

/**
 * ANCHOR for the "this dose offers NO confirm controls" assertions below.
 *
 * `queryByRole(...)` returns null just as readily for a component that rendered
 * NOTHING as for one that deliberately withheld a control, so an absence
 * assertion on its own reads green when the whole action bar fails to render —
 * and what those four tests guard is a permission-and-timing gate on a MEDICAL
 * action (logging a dose against the adherence record a clinician reads). Every
 * medication this component renders carries the overflow menu (Edit +
 * Discontinue/Reactivate + Delete, three items), so a `getBy*` for it THROWS
 * when the bar is missing. Same pattern as `sidebarAssistant()` in
 * `AppLayout.aiGate.test.tsx`.
 */
function medicationActionBar(): HTMLElement {
  return screen.getByTestId('event-detail-actions');
}

describe('EventDetailActions', () => {
  it('an inactive medication prompts to reactivate instead of opening the editor', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const inactive = makeMed({ discontinued_at: '2026-07-01T12:00:00Z' });

    render(
      <EventDetailActions
        circleId="circle-1"
        careRecipientTimezone="America/New_York"
        onConfirmDose={vi.fn()}
        event={inactive}
        onEdit={onEdit}
        onDelete={vi.fn()}
        onDiscontinue={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(onEdit).not.toHaveBeenCalled();
    expect(
      screen.getByText('This medication is inactive. Reactivate it to make changes.')
    ).toBeInTheDocument();
  });

  it('WA6: after reactivate-for-edit succeeds, Edit opens the editor directly on the next click', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const inactive = makeMed({ discontinued_at: '2026-07-01T12:00:00Z' });

    render(
      <EventDetailActions
        circleId="circle-1"
        careRecipientTimezone="America/New_York"
        onConfirmDose={vi.fn()}
        event={inactive}
        onEdit={onEdit}
        onDelete={vi.fn()}
        onDiscontinue={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    // The confirm dialog's own "Reactivate" button, disambiguated from the
    // toggle item in the overflow menu (which ALSO reads "Reactivate" while
    // inactive).
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reactivate' }));

    await waitFor(() =>
      expect(statusMutateAsync).toHaveBeenCalledWith('circle-1', 'm-1', false, 'series')
    );

    // Guard is gone; a second Edit click goes straight to the editor — no
    // second reactivate prompt for a medication that was JUST reactivated.
    expect(
      screen.queryByText('This medication is inactive. Reactivate it to make changes.')
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('WA6: the Discontinue/Reactivate toggle label flips to Discontinue immediately after reactivating', async () => {
    const user = userEvent.setup();
    const inactive = makeMed({ discontinued_at: '2026-07-01T12:00:00Z' });

    render(
      <EventDetailActions
        circleId="circle-1"
        careRecipientTimezone="America/New_York"
        onConfirmDose={vi.fn()}
        event={inactive}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onDiscontinue={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: 'Reactivate' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reactivate' }));

    await waitFor(() => expect(statusMutateAsync).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('button', { name: 'Discontinue' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reactivate' })).not.toBeInTheDocument();
  });

  it('WA6: calls the optional onReactivated callback so a parent can refresh its own stale snapshot', async () => {
    const user = userEvent.setup();
    const onReactivated = vi.fn();
    const inactive = makeMed({ discontinued_at: '2026-07-01T12:00:00Z' });

    render(
      <EventDetailActions
        circleId="circle-1"
        careRecipientTimezone="America/New_York"
        onConfirmDose={vi.fn()}
        event={inactive}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onDiscontinue={vi.fn()}
        onReactivated={onReactivated}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reactivate' }));

    await waitFor(() => expect(onReactivated).toHaveBeenCalledTimes(1));
  });

  // REACTIVATE-BEFORE-EDIT ASKS (owner decision 2026-12-03: the app asks, the customer decides). With another
  // linked time at the same dose it is the Reactivate question; "Only" never breaks the link.
  describe('reactivate-for-edit with another linked time at the same dose', () => {
    const stopped = '2026-07-01T12:00:00Z';
    const eveningTime = () =>
      makeMed({ id: 'evening', scheduled_time: '20:00:00', refill_group_id: 'root-morning', discontinued_at: stopped });
    const open = async (user: ReturnType<typeof userEvent.setup>) => {
      // The tapped dose is a CHILD instance of the 08:00 series: requests target its parent root.
      const morningDose = makeMed({ id: 'morning-child', parent_event_id: 'root-morning', discontinued_at: stopped });
      extraRoster = [eveningTime()];
      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={morningDose}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );
      await user.click(screen.getByRole('button', { name: 'Edit' }));
    };

    it('POSITIVE "Both times" sends one series-scoped reactivate per time, and reports 2', async () => {
      const user = userEvent.setup();
      await open(user);
      expect(screen.getByText('Reactivate both times?')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Both times' }));
      await waitFor(() => expect(statusMutateAsync).toHaveBeenCalledTimes(2));
      expect(statusMutateAsync.mock.calls.map((c) => [c[1], c[2], c[3]]).sort()).toEqual([
        ['evening', false, 'series'],
        ['root-morning', false, 'series'],
      ]);
      expect(medicationLinkedChoice).toHaveBeenCalledWith({ action: 'restart', choice: 'all', total: 2 });
      expect(medicationReactivated).toHaveBeenCalledTimes(1);
      expect(medicationReactivated).toHaveBeenCalledWith('circle-1', { surface: 'calendar', seriesCount: 2 });
      expect(showToast).toHaveBeenCalledWith('Medication reactivated', 'success');
    });

    it('POSITIVE "Only 8:00 AM" reactivates just that series and the editor can open', async () => {
      const user = userEvent.setup();
      await open(user);
      await user.click(screen.getByRole('button', { name: 'Only 8:00 AM' }));
      await waitFor(() => expect(statusMutateAsync).toHaveBeenCalledTimes(1));
      expect(statusMutateAsync).toHaveBeenCalledWith('circle-1', 'root-morning', false, 'series');
      expect(medicationReactivated).toHaveBeenCalledWith('circle-1', { surface: 'calendar', seriesCount: 1 });
    });

    it('NEGATIVE closing the question reactivates nothing', async () => {
      const user = userEvent.setup();
      await open(user);
      await user.click(screen.getByTestId('confirm-dialog-close'));
      expect(statusMutateAsync).not.toHaveBeenCalled();
      expect(medicationReactivated).not.toHaveBeenCalled();
      expect(medicationLinkedChoice).toHaveBeenCalledWith({ action: 'restart', choice: 'dismissed', total: 2 });
    });
  });

  it('the single-series case (the common one) reports the server series_count of 1', async () => {
    const user = userEvent.setup();
    const inactive = makeMed({ discontinued_at: '2026-07-01T12:00:00Z' });
    render(
      <EventDetailActions
        circleId="circle-1"
        careRecipientTimezone="America/New_York"
        onConfirmDose={vi.fn()}
        event={inactive}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onDiscontinue={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reactivate' }));

    await waitFor(() => expect(statusMutateAsync).toHaveBeenCalledTimes(1));
    expect(statusMutateAsync).toHaveBeenCalledWith('circle-1', 'm-1', false, 'series');
    expect(medicationReactivated).toHaveBeenCalledTimes(1);
    expect(medicationReactivated).toHaveBeenCalledWith('circle-1', {
      surface: 'calendar',
      seriesCount: 1,
    });
    expect(showToast).toHaveBeenCalledWith('Medication reactivated', 'success');
  });

  it('targets the parent series root when a CHILD instance was tapped', async () => {
    const user = userEvent.setup();
    const inactiveChild = makeMed({
      id: 'child-1',
      parent_event_id: 'root-1',
      discontinued_at: '2026-07-01T12:00:00Z',
    });

    render(
      <EventDetailActions
        circleId="circle-1"
        careRecipientTimezone="America/New_York"
        onConfirmDose={vi.fn()}
        event={inactiveChild}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onDiscontinue={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reactivate' }));

    await waitFor(() => expect(statusMutateAsync).toHaveBeenCalledTimes(1));
    expect(statusMutateAsync).toHaveBeenCalledWith('circle-1', 'root-1', false, 'series');
  });

  // The plural count copy is gone with the client-side fan-out, but the toast
  // that replaced it still has to exist in Spanish — a missing translation
  // renders the raw key, which a key-parity JSON diff cannot see.
  it('ES: the reactivate toast renders in Spanish', async () => {
    const user = userEvent.setup();
    await i18n.changeLanguage('es');
    const inactive = makeMed({ discontinued_at: '2026-07-01T12:00:00Z' });

    render(
      <EventDetailActions
        circleId="circle-1"
        careRecipientTimezone="America/New_York"
        onConfirmDose={vi.fn()}
        event={inactive}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onDiscontinue={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Editar' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reactivar' }));

    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith('Medicamento reactivado', 'success')
    );
  });

  it('a FAILED PATCH reports no success: no analytics event, no success toast, an error toast naming the time', async () => {
    const user = userEvent.setup();
    statusMutateAsync.mockRejectedValue(new Error('403'));
    const inactive = makeMed({ discontinued_at: '2026-07-01T12:00:00Z' });

    render(
      <EventDetailActions
        circleId="circle-1"
        careRecipientTimezone="America/New_York"
        onConfirmDose={vi.fn()}
        event={inactive}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onDiscontinue={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reactivate' }));

    await waitFor(() => expect(statusMutateAsync).toHaveBeenCalledTimes(1));
    expect(medicationReactivated).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalledWith('Medication reactivated', 'success');
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        'Done, except for 8:00 AM. Those times did not change.',
        'error',
        expect.objectContaining({ label: 'Retry' })
      )
    );
  });

  // FOUNDER DIRECTIVE — once a task is completed it is no longer editable.
  // The Edit button disappears (same shape as Mark complete disappearing);
  // Delete is deliberately unchanged. Scoped to tasks only.
  it('a completed task offers no Edit button — Delete remains', () => {
    const completedTask = makeMed({
      id: 't-1',
      event_type: 'task',
      title: 'Pick up prescription',
      medication_name: null,
      medication_dosage: null,
      completed_at: '2026-07-29T15:00:00Z',
    });

    render(
      <EventDetailActions
        circleId="circle-1"
        careRecipientTimezone="America/New_York"
        onConfirmDose={vi.fn()}
        event={completedTask}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onDiscontinue={vi.fn()}
      />
    );

    // Edit is the only OTHER secondary action a task has, and it's hidden —
    // so Delete is the sole overflow item and renders inline, with no
    // one-item menu to hide it behind.
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(screen.getByTestId('event-detail-locked-hint')).toBeInTheDocument();
  });

  it('an open task keeps Edit and Done', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const openTask = makeMed({
      id: 't-2',
      event_type: 'task',
      title: 'Pick up prescription',
      medication_name: null,
      medication_dosage: null,
      completed_at: null,
    });

    render(
      <EventDetailActions
        circleId="circle-1"
        careRecipientTimezone="America/New_York"
        onConfirmDose={vi.fn()}
        event={openTask}
        onEdit={onEdit}
        onDelete={vi.fn()}
        onDiscontinue={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    // Two overflow items (Edit, Delete) → a real menu, not the inline solo case.
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  // OWNER DECISION 2026-10-10 — a RECURRING task keeps Edit on EVERY
  // occurrence, completed and past ones included (Edit edits the series). Only
  // a completed ONE-OFF task stays locked (the test above). "Recurring" is
  // `recurrence_rule || parent_event_id`: the root carries the rule (and is its
  // own start-date occurrence — the original bug: completing day one locked
  // the series), a materialized child carries only the parent id.
  describe('a COMPLETED occurrence of a RECURRING task keeps Edit', () => {
    const completedOccurrence = (overrides: Partial<CalendarEvent>): CalendarEvent =>
      makeMed({
        id: 't-occ',
        event_type: 'task',
        title: 'Water the plants',
        medication_name: null,
        medication_dosage: null,
        completed_at: '2026-07-29T15:00:00Z',
        ...overrides,
      });

    it.each([
      ['the ROOT (its own start-date occurrence)', { recurrence_rule: 'daily', parent_event_id: null }],
      ['a materialized CHILD', { recurrence_rule: null, parent_event_id: 'root-1' }],
      [
        'a VIRTUAL occurrence',
        { id: 'root-1_2026-07-29', recurrence_rule: 'daily', parent_event_id: 'root-1', is_virtual: true },
      ],
    ] as const)('%s: Edit is offered and opens the editor', async (_label, overrides) => {
      const user = userEvent.setup();
      const onEdit = vi.fn();
      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={completedOccurrence(overrides)}
          onEdit={onEdit}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );

      // Completed: no Mark complete. Edit + Delete → the overflow menu.
      expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Edit' }));
      expect(onEdit).toHaveBeenCalledTimes(1);
    });

    it('completing a recurring occurrence in place leaves its Edit live', async () => {
      const user = userEvent.setup();
      completeMutateAsync.mockResolvedValue({
        ...completedOccurrence({ recurrence_rule: 'daily', parent_event_id: null }),
      });
      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={completedOccurrence({
            recurrence_rule: 'daily',
            parent_event_id: null,
            completed_at: null,
          })}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );

      await user.click(screen.getByRole('button', { name: 'Done' }));
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
      );
      expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // WHICH OCCURRENCE IS BEING COMPLETED
  //
  // `completed_at` lives on a ROW, and one row is one occurrence. A recurring
  // series' later occurrences are VIRTUAL — the backend synthesises them with a
  // composite id (`${parentId}_${date}`, `is_virtual: true`) that matches no
  // `id` column — so this modal has to address the ROOT and name the day. Post
  // `event.id` and a virtual occurrence can only 404; post the root with no
  // date and the server stamps the series' FIRST day, which is the production
  // bug (14 mis-stamped series across 7 households).
  //
  // These assert the mutation's ARGUMENTS, not that a button rendered.
  // ──────────────────────────────────────────────────────────────────────────
  describe('completing an occurrence of a recurring series', () => {
    async function clickComplete(event: CalendarEvent): Promise<void> {
      const user = userEvent.setup();
      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={event}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );
      await user.click(screen.getByRole('button', { name: 'Done' }));
      await waitFor(() => expect(completeMutateAsync).toHaveBeenCalledTimes(1));
    }

    it('a VIRTUAL occurrence posts the ROOT id plus its own date', async () => {
      await clickComplete(
        makeMed({
          // Exactly what generateVirtualInstances emits.
          id: 'parent-1_2026-08-06',
          parent_event_id: 'parent-1',
          is_virtual: true,
          event_type: 'task',
          title: 'Water the plants',
          medication_name: null,
          medication_dosage: null,
          scheduled_date: '2026-08-06',
          completed_at: null,
        })
      );

      expect(completeMutateAsync).toHaveBeenCalledWith({
        quietRetry: true,
        eventId: 'parent-1',
        scheduledDate: '2026-08-06',
        // Verify-before-alert re-reads the OCCURRENCE that was pressed, never the root.
        occurrence: expect.objectContaining({
          id: 'parent-1_2026-08-06',
          parent_event_id: 'parent-1',
          scheduled_date: '2026-08-06',
        }),
      });
    });

    // A MATERIALIZED CHILD IS ITS OWN OCCURRENCE — POST ITS OWN ID.
    //
    // This test used to assert the opposite (root + date), on the theory that
    // the server always resolves a root+date back to the same child row. It
    // does not: that resolution is gated on the addressed row STILL RECURRING
    // (`backend/src/routes/calendarEvents.ts`:
    // `if (addressed.recurrence_rule && !addressed.parent_event_id)`). Clear
    // the rule on the series — "Repeat: Never" in the editor — and the whole
    // block is skipped, leaving `targetEventId = eventId`: the PARENT row, on
    // a DIFFERENT DAY, is stamped completed while the occurrence the caregiver
    // pressed stays open. `pruneOffPatternFutureChildren` deletes only FUTURE
    // off-pattern children, so past materialized children survive that edit and
    // the calendar keeps rendering them — this is reachable, not theoretical.
    //
    // `is_virtual` is the discriminator, not "does it have a parent_event_id".
    // A virtual instance has no row to address; a physical one is the row.
    it('a PHYSICAL child is addressed by its OWN id, with no date', async () => {
      await clickComplete(
        makeMed({
          id: 'child-0806',
          parent_event_id: 'parent-1',
          // Not virtual: the backend materialized this row and sent it as-is.
          is_virtual: false,
          event_type: 'task',
          title: 'Water the plants',
          medication_name: null,
          medication_dosage: null,
          scheduled_date: '2026-08-06',
          completed_at: null,
        })
      );

      expect(completeMutateAsync).toHaveBeenCalledWith({
        quietRetry: true,
        eventId: 'child-0806',
        scheduledDate: undefined,
        occurrence: expect.objectContaining({ id: 'child-0806' }),
      });
    });

    it('a child row with is_virtual ABSENT is still treated as physical', async () => {
      // `is_virtual` is optional on the wire (`api/calendarEvents.ts`) and the
      // list response omits it for real rows. Absent must mean physical —
      // reading it as "unknown, assume virtual" reinstates the parent-stamping
      // bug for every row the backend does not bother to flag.
      await clickComplete(
        makeMed({
          id: 'child-0807',
          parent_event_id: 'parent-1',
          event_type: 'task',
          title: 'Water the plants',
          medication_name: null,
          medication_dosage: null,
          scheduled_date: '2026-08-07',
          completed_at: null,
        })
      );

      expect(completeMutateAsync).toHaveBeenCalledWith({
        quietRetry: true,
        eventId: 'child-0807',
        scheduledDate: undefined,
        occurrence: expect.objectContaining({ id: 'child-0807' }),
      });
    });

    it('a ONE-OFF task sends NO date — the request shipped clients make', async () => {
      await clickComplete(
        makeMed({
          id: 't-solo',
          parent_event_id: null,
          event_type: 'task',
          title: 'Pick up prescription',
          medication_name: null,
          medication_dosage: null,
          scheduled_date: '2026-08-06',
          completed_at: null,
        })
      );

      // `scheduledDate: undefined`, so `completeEvent` sends no body at all.
      expect(completeMutateAsync).toHaveBeenCalledWith({
        quietRetry: true,
        eventId: 't-solo',
        scheduledDate: undefined,
        occurrence: expect.objectContaining({ id: 't-solo' }),
      });
    });

    it("a series ROOT on its own start date sends no date either", async () => {
      // The root IS that day's occurrence (`parent_event_id` null), so there is
      // nothing to disambiguate and the request stays body-less.
      await clickComplete(
        makeMed({
          id: 'parent-1',
          parent_event_id: null,
          recurrence_rule: 'daily',
          event_type: 'task',
          title: 'Water the plants',
          medication_name: null,
          medication_dosage: null,
          scheduled_date: '2026-08-01',
          completed_at: null,
        })
      );

      expect(completeMutateAsync).toHaveBeenCalledWith({
        quietRetry: true,
        eventId: 'parent-1',
        scheduledDate: undefined,
        occurrence: expect.objectContaining({ id: 'parent-1' }),
      });
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // THE COMPLETION MUST SHOW WITHOUT A CLOSE/REOPEN.
  //
  // `event` is a SNAPSHOT the parent set once, when the detail modal opened.
  // Before this fix a successful completion changed nothing on screen: Mark
  // complete stayed live (offering to complete an already-stamped row), a
  // completed task kept its Edit affordance, and the modal's "Completed on"
  // row — drawn by the PARENT from the same object — never appeared. The
  // caregiver read a working write as a broken one and clicked again.
  //
  // Two halves, mirroring the WA6 reactivate precedent above:
  //   - this component's own local override (its buttons), and
  //   - `onCompleted`, carrying the SERVER'S ROW up so the parent can restamp
  //     its snapshot. The row matters: completing a virtual occurrence past
  //     the materializer horizon CREATES a physical row whose id the client
  //     has never seen, so no cache entry under the posted (root) id can
  //     describe it.
  // ──────────────────────────────────────────────────────────────────────────
  describe('reflecting the completion in place', () => {
    const openTask = (overrides: Partial<CalendarEvent> = {}): CalendarEvent =>
      makeMed({
        id: 't-solo',
        event_type: 'task',
        title: 'Pick up prescription',
        medication_name: null,
        medication_dosage: null,
        parent_event_id: null,
        completed_at: null,
        ...overrides,
      });

    it('a PHYSICAL row: Mark complete disappears the moment the write lands', async () => {
      const user = userEvent.setup();
      completeMutateAsync.mockResolvedValue({
        ...openTask(),
        completed_at: '2026-07-29T15:00:00Z',
        completed_by: 'u-9',
      });

      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={openTask()}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );

      await user.click(screen.getByRole('button', { name: 'Done' }));

      // NO re-render from a new `event` prop — the parent still holds the old
      // snapshot, exactly as it does in production.
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
      );
      // ...and completion is terminal, so the task's Edit is gone too, which
      // leaves Delete as the sole secondary action rendered inline (no menu).
      expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    });

    it('a PHYSICAL row: onCompleted hands the parent the stamped row', async () => {
      const user = userEvent.setup();
      const onCompleted = vi.fn();
      completeMutateAsync.mockResolvedValue({
        ...openTask(),
        completed_at: '2026-07-29T15:00:00Z',
        completed_by: 'u-9',
      });

      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={openTask()}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
          onCompleted={onCompleted}
        />
      );

      await user.click(screen.getByRole('button', { name: 'Done' }));

      await waitFor(() => expect(onCompleted).toHaveBeenCalledTimes(1));
      expect(onCompleted.mock.calls[0][0]).toMatchObject({
        completed_at: '2026-07-29T15:00:00Z',
        completed_by: 'u-9',
      });
    });

    it('a VIRTUAL occurrence: onCompleted carries the NEWLY CREATED row, not the posted root', async () => {
      const user = userEvent.setup();
      const onCompleted = vi.fn();
      const virtual = openTask({
        // Exactly what generateVirtualInstances emits: a composite id matching
        // no `id` column, beyond the materializer's 3-day horizon.
        id: 'parent-1_2026-08-06',
        parent_event_id: 'parent-1',
        is_virtual: true,
        scheduled_date: '2026-08-06',
      });
      // The server materialized the day: a BRAND-NEW physical row, an id the
      // client has never seen, under no cache key it could have invalidated.
      completeMutateAsync.mockResolvedValue({
        ...virtual,
        id: 'child-created-0806',
        is_virtual: false,
        completed_at: '2026-08-06T14:00:00Z',
        completed_by: 'u-9',
      });

      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={virtual}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
          onCompleted={onCompleted}
        />
      );

      await user.click(screen.getByRole('button', { name: 'Done' }));

      // The request shape is unchanged — root + date.
      await waitFor(() =>
        expect(completeMutateAsync).toHaveBeenCalledWith({
        quietRetry: true,
          eventId: 'parent-1',
          scheduledDate: '2026-08-06',
          occurrence: expect.objectContaining({ scheduled_date: '2026-08-06' }),
        })
      );
      await waitFor(() => expect(onCompleted).toHaveBeenCalledTimes(1));
      // The completion read off the RESPONSE, whose id is the new row's.
      expect(onCompleted.mock.calls[0][0]).toMatchObject({
        id: 'child-created-0806',
        completed_at: '2026-08-06T14:00:00Z',
      });
      // ...and this component's own action set already reflects it.
      expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    });

    it('a FAILED completion leaves Mark complete live — nothing is stamped optimistically', async () => {
      const user = userEvent.setup();
      const onCompleted = vi.fn();
      completeMutateAsync.mockRejectedValue(new Error('403'));

      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={openTask()}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
          onCompleted={onCompleted}
        />
      );

      await user.click(screen.getByRole('button', { name: 'Done' }));

      await waitFor(() => expect(completeMutateAsync).toHaveBeenCalledTimes(1));
      expect(onCompleted).not.toHaveBeenCalled();
      expect(showToast).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    });

    // WCAG 2.4.3 (focus order) / 2.1.2 (no keyboard trap).
    //
    // `disabled={completeEvent.isPending}` lands the instant the request
    // starts, and A BROWSER BLURS AN ELEMENT THE MOMENT IT BECOMES DISABLED.
    // jsdom does not — which is exactly why the test above, and the two
    // success-path tests before it, cannot see this: they never lose focus in
    // the first place. So this test performs the blur the browser would, and
    // then asserts on where focus is once the request FAILS. The success path
    // already recovers (the row's `tabIndex={-1}` landing spot); the failure
    // path re-enabled the button and recovered nothing, leaving focus on
    // `<body>` — and `Modal` binds Escape/Tab as a React `onKeyDown` on its own
    // backdrop div, so from `<body>` Escape stops closing the dialog and the
    // focus trap is dead. Rendering INSIDE a real Modal is the point: bare, as
    // the test above renders it, there is no trap to break.
    it('a FAILED completion puts focus back in the dialog — the browser blurred the disabling button', async () => {
      const user = userEvent.setup();
      let rejectComplete: (reason: unknown) => void = () => {};
      completeMutateAsync.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            rejectComplete = reject;
          })
      );

      render(
        <Modal title="Pick up prescription" onClose={vi.fn()} closeLabel="Close">
          <EventDetailActions
            circleId="circle-1"
            careRecipientTimezone="America/New_York"
            onConfirmDose={vi.fn()}
            event={openTask()}
            onEdit={vi.fn()}
            onDelete={vi.fn()}
            onDiscontinue={vi.fn()}
          />
        </Modal>
      );

      await user.click(screen.getByRole('button', { name: 'Done' }));
      await waitFor(() => expect(completeMutateAsync).toHaveBeenCalledTimes(1));

      // What the browser does, and jsdom does not.
      (document.activeElement as HTMLElement).blur();
      expect(document.body).toHaveFocus();

      await act(async () => {
        rejectComplete(new Error('500'));
      });

      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Done' })).toHaveFocus()
      );
    });
  });

  // OWNER DECISION 2026-12-06 — a completed ONE-OFF appointment is a record, like a completed one-off task:
  // no Edit (the 1.4.6 server answers 409 COMPLETED_ITEM_READ_ONLY to a title/date/time/assignee change), one
  // plain line says why. Delete and the notes stay. A repeating appointment keeps Edit (it edits the series).
  describe('completed appointments (2026-12-06)', () => {
    const LINE = "Completed items can't be edited. You can still add notes.";
    const appt = (over: Partial<CalendarEvent> = {}): CalendarEvent =>
      makeMed({
        id: 'a-1',
        event_type: 'appointment',
        title: 'Cardiology follow-up',
        medication_name: null,
        medication_dosage: null,
        completed_at: '2026-07-29T15:00:00Z',
        ...over,
      });
    function renderAppt(event: CalendarEvent, onEdit = vi.fn()): void {
      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={event}
          onEdit={onEdit}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );
    }

    it('P: a completed one-off appointment has NO Edit and shows the line; Delete remains', () => {
      renderAppt(appt());
      expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
      expect(screen.getByTestId('event-detail-locked-hint')).toHaveTextContent(LINE);
    });

    it('P: a completed one-off TASK is still locked and shows the same line', () => {
      renderAppt(appt({ id: 't-9', event_type: 'task', title: 'Refill pillbox' }));
      expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
      expect(screen.getByTestId('event-detail-locked-hint')).toHaveTextContent(LINE);
    });

    it('P: the line is the same words in Spanish', async () => {
      await i18n.changeLanguage('es');
      renderAppt(appt());
      expect(screen.getByTestId('event-detail-locked-hint')).toHaveTextContent(
        'Los elementos completados no se pueden editar. Aún puedes agregar notas.'
      );
    });

    it('P: completing a one-off appointment here hides Edit and shows the line at once', async () => {
      const user = userEvent.setup();
      completeMutateAsync.mockResolvedValue({ ...appt(), completed_at: '2026-07-29T16:00:00Z' });
      renderAppt(appt({ completed_at: null }));
      expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
      expect(screen.queryByTestId('event-detail-locked-hint')).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Mark complete' }));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull());
      expect(screen.getByTestId('event-detail-locked-hint')).toHaveTextContent(LINE);
    });

    it('N: an OPEN appointment keeps Edit and Mark complete, and shows no line', () => {
      renderAppt(appt({ completed_at: null }));
      expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Mark complete' })).toBeInTheDocument();
      expect(screen.queryByTestId('event-detail-locked-hint')).toBeNull();
    });

    it.each([
      ['the ROOT', { recurrence_rule: 'weekly', parent_event_id: null }],
      ['a materialized CHILD', { recurrence_rule: null, parent_event_id: 'root-1' }],
      ['a VIRTUAL occurrence', { id: 'root-1_2026-07-29', recurrence_rule: 'weekly', parent_event_id: 'root-1', is_virtual: true }],
    ] as const)('N: a completed REPEATING appointment (%s) keeps Edit and shows no line', async (_l, over) => {
      const user = userEvent.setup();
      const onEdit = vi.fn();
      renderAppt(appt(over), onEdit);
      expect(screen.queryByTestId('event-detail-locked-hint')).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Edit' }));
      expect(onEdit).toHaveBeenCalledTimes(1);
    });

    it('N: a completed REPEATING task shows no line either', () => {
      renderAppt(appt({ event_type: 'task', recurrence_rule: 'daily' }));
      expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
      expect(screen.queryByTestId('event-detail-locked-hint')).toBeNull();
    });

    it('N: a VIEW-ONLY member (canEdit false) sees no line: the line promises notes and the actions row is not theirs', () => {
      const event = appt();
      render(
        <QueryClientProvider client={new QueryClient()}>
        <EventDetailModal
          event={event}
          careRecipientTimezone="America/New_York"
          circleId="circle-1"
          canEdit={false}
          onClose={vi.fn()}
          editActions={
            <EventDetailActions
              circleId="circle-1"
              careRecipientTimezone="America/New_York"
              onConfirmDose={vi.fn()}
              event={event}
              onEdit={vi.fn()}
              onDelete={vi.fn()}
              onDiscontinue={vi.fn()}
            />
          }
        />
        </QueryClientProvider>
      );
      expect(screen.getByText('Get the full experience.')).toBeInTheDocument();
      expect(screen.queryByTestId('event-detail-locked-hint')).toBeNull();
      expect(screen.queryByText(LINE)).toBeNull();
    });

    it('N: a medication (even with a completed_at) keeps Edit and shows no line', () => {
      renderAppt(makeMed({ completed_at: '2026-07-29T15:00:00Z' }));
      expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
      expect(screen.queryByTestId('event-detail-locked-hint')).toBeNull();
    });
  });

  it('an active medication opens the editor directly (no guard)', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const active = makeMed();

    render(
      <EventDetailActions
        circleId="circle-1"
        careRecipientTimezone="America/New_York"
        onConfirmDose={vi.fn()}
        event={active}
        onEdit={onEdit}
        onDelete={vi.fn()}
        onDiscontinue={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
  // ==========================================================================
  // DOSE CONFIRMATION FROM A CALENDAR SURFACE — the reversal
  // --------------------------------------------------------------------------
  // This modal used to render no mark-taken control at all, on the theory that
  // a confirm on an inactive medication could only ever 409. The cost was worse
  // than the 409: a dose really GIVEN but not yet logged when the medication
  // was stopped could never be logged, so it stays scheduled-and-missed in the
  // clinician-facing adherence report forever.
  //
  // The predicate is about what the SURFACE fetched, not about the medication's
  // state: the calendar fetches WITHOUT `includeDiscontinued` and the backend
  // has already filtered it to due-only occurrences, so a dose that is VISIBLE
  // here is confirmable — `discontinued_at` is not consulted. (The Medications
  // roster does pass the flag and can hold not-due occurrences; it renders no
  // dose-confirmation control at all — see MedicationsPage.)
  // ==========================================================================
  describe('dose confirmation', () => {
    // A day that has definitively arrived in any timezone, so the assertions
    // never depend on the runner's clock.
    const PAST_DOSE = { scheduled_date: '2020-01-02', scheduled_time: '08:00:00' };

    it('an INACTIVE medication dose still offers Mark taken and Skip dose', async () => {
      const user = userEvent.setup();
      const onConfirmDose = vi.fn();
      const inactiveDose = makeMed({
        ...PAST_DOSE,
        discontinued_at: '2026-07-01T12:00:00Z',
        confirmation: null,
      });

      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={onConfirmDose}
          event={inactiveDose}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );

      await user.click(screen.getByRole('button', { name: 'Mark Metformin as taken' }));
      expect(onConfirmDose).toHaveBeenCalledWith('taken');

      await user.click(screen.getByRole('button', { name: 'Skip dose' }));
      expect(onConfirmDose).toHaveBeenCalledWith('skipped');
      expect(onConfirmDose).toHaveBeenCalledTimes(2);
    });

    it('the inactive dose keeps the reactivate-to-edit guard AND the full action set', async () => {
      const user = userEvent.setup();
      const onEdit = vi.fn();
      const inactiveDose = makeMed({
        ...PAST_DOSE,
        discontinued_at: '2026-07-01T12:00:00Z',
      });

      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={inactiveDose}
          onEdit={onEdit}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );

      // Only ACTIONABILITY of the dose changed — the medication is still
      // inactive, and every other action behaves exactly as before (now
      // behind the overflow menu, alongside Mark taken/Skip dose inline).
      expect(screen.getByRole('button', { name: 'Mark Metformin as taken' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Reactivate' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Edit' }));
      expect(onEdit).not.toHaveBeenCalled();
      expect(
        screen.getByText('This medication is inactive. Reactivate it to make changes.')
      ).toBeInTheDocument();
    });

    it('an ACTIVE medication dose offers the identical pair — the control is not tied to discontinued_at', () => {
      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={makeMed({ ...PAST_DOSE, discontinued_at: null })}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );

      expect(screen.getByRole('button', { name: 'Mark Metformin as taken' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Skip dose' })).toBeInTheDocument();
    });

    it('a dose that is already logged offers no confirm controls — it shows its status instead', () => {
      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={makeMed({
            ...PAST_DOSE,
            discontinued_at: '2026-07-01T12:00:00Z',
            confirmation: {
              status: 'taken',
              confirmed_at: '2020-01-02T13:05:00Z',
              confirmed_by: 'u1',
            },
          })}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );

      expect(medicationActionBar()).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Mark Metformin as taken' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Skip dose' })).toBeNull();
    });

    it('an auto-missed dose still asks — the cron wrote that row, no human did', () => {
      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={makeMed({
            ...PAST_DOSE,
            discontinued_at: '2026-07-01T12:00:00Z',
            confirmation: {
              status: 'missed',
              confirmed_at: '2020-01-02T13:05:00Z',
              confirmed_by: 'system',
            },
          })}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );

      expect(screen.getByRole('button', { name: 'Mark Metformin as taken' })).toBeInTheDocument();
    });

    it('a dose whose DAY has not arrived in the care recipient timezone offers no controls', () => {
      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={makeMed({ scheduled_date: '2999-01-01', scheduled_time: '08:00:00' })}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );

      expect(medicationActionBar()).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Mark Metformin as taken' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Skip dose' })).toBeNull();
    });

    // ======================================================================
    // TIMING — `isDoseConfirmable`, the ported mobile predicate.
    // A day-granularity check ("has the dose's day arrived?") was not enough:
    // at noon it put a live Mark taken on an 8 PM dose, and confirming a dose
    // that has not happened falsifies the adherence record a clinician reads.
    // The pair now opens DOSE_EARLY_CONFIRM_WINDOW_MINUTES (2h) early.
    // Time is pinned with fake Date timers so nothing depends on the runner's
    // clock (the dev machine is America/Denver).
    // ======================================================================
    describe('confirm window', () => {
      // 2026-08-05 16:07 UTC = 12:07 PM in New York, same calendar day.
      const NOON_ET = new Date('2026-08-05T16:07:00Z');
      const TZ = 'America/New_York';

      function renderAt(now: Date, event: CalendarEvent): { unmount: () => void } {
        vi.useFakeTimers({ toFake: ['Date'], now });
        return render(
          <EventDetailActions
            circleId="circle-1"
            careRecipientTimezone={TZ}
            onConfirmDose={vi.fn()}
            event={event}
            onEdit={vi.fn()}
            onDelete={vi.fn()}
            onDiscontinue={vi.fn()}
          />
        );
      }

      afterEach(() => {
        vi.useRealTimers();
      });

      it('offers NO controls for a dose 8 hours out today — the day arriving is not enough', () => {
        renderAt(NOON_ET, makeMed({ scheduled_date: '2026-08-05', scheduled_time: '20:00:00' }));

        expect(medicationActionBar()).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Mark Metformin as taken' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Skip dose' })).toBeNull();
      });

      it('offers the pair once the dose is inside the 2h window', () => {
        renderAt(NOON_ET, makeMed({ scheduled_date: '2026-08-05', scheduled_time: '13:00:00' }));

        expect(screen.getByRole('button', { name: 'Mark Metformin as taken' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Skip dose' })).toBeInTheDocument();
      });

      it('opens exactly at scheduled_time − 2h and not a minute earlier', () => {
        // Boundary for 12:07 PM is a 14:07 dose.
        const atBoundary = renderAt(
          NOON_ET,
          makeMed({ scheduled_date: '2026-08-05', scheduled_time: '14:07:00' })
        );
        expect(screen.getByRole('button', { name: 'Mark Metformin as taken' })).toBeInTheDocument();
        atBoundary.unmount();

        renderAt(NOON_ET, makeMed({ scheduled_date: '2026-08-05', scheduled_time: '14:08:00' }));
        expect(screen.queryByRole('button', { name: 'Mark Metformin as taken' })).toBeNull();
      });

      it('keeps the pair on an overdue dose earlier the same day', () => {
        renderAt(NOON_ET, makeMed({ scheduled_date: '2026-08-05', scheduled_time: '08:00:00' }));

        expect(screen.getByRole('button', { name: 'Mark Metformin as taken' })).toBeInTheDocument();
      });

      // The window is measured in the CARE RECIPIENT's timezone. Same instant,
      // same dose, opposite answers.
      it('the care recipient timezone decides, never the viewer clock', () => {
        // 2026-08-05 01:30 UTC = 21:30 on 08-04 in NY, 19:30 on 08-04 in Denver.
        const instant = new Date('2026-08-05T01:30:00Z');
        const dose = makeMed({ scheduled_date: '2026-08-04', scheduled_time: '22:00:00' });

        vi.useFakeTimers({ toFake: ['Date'], now: instant });
        const ny = render(
          <EventDetailActions
            circleId="circle-1"
            careRecipientTimezone="America/New_York"
            onConfirmDose={vi.fn()}
            event={dose}
            onEdit={vi.fn()}
            onDelete={vi.fn()}
            onDiscontinue={vi.fn()}
          />
        );
        // 30 minutes away in New York → open.
        expect(screen.getByRole('button', { name: 'Mark Metformin as taken' })).toBeInTheDocument();
        ny.unmount();

        render(
          <EventDetailActions
            circleId="circle-1"
            careRecipientTimezone="America/Denver"
            onConfirmDose={vi.fn()}
            event={dose}
            onEdit={vi.fn()}
            onDelete={vi.fn()}
            onDiscontinue={vi.fn()}
          />
        );
        // 2.5 hours away in Denver → still closed.
        expect(screen.queryByRole('button', { name: 'Mark Metformin as taken' })).toBeNull();
      });

      // isDoseConfirmable allows a TIMELESS dose on its own day, but the
      // confirm endpoint requires a scheduled_time — this surface keeps that
      // guard alongside the predicate.
      it('an all-day medication row is still never confirmable here', () => {
        renderAt(NOON_ET, makeMed({ scheduled_date: '2026-08-05', scheduled_time: null }));

        expect(medicationActionBar()).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Mark Metformin as taken' })).toBeNull();
      });
    });

    it('tasks and appointments never render dose controls — Complete is their verb', () => {
      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={makeMed({
            ...PAST_DOSE,
            id: 't-3',
            event_type: 'task',
            title: 'Pick up prescription',
            medication_name: null,
            medication_dosage: null,
          })}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );

      expect(screen.queryByRole('button', { name: 'Mark Metformin as taken' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    });

    it('ES: the dose controls render in Spanish', async () => {
      await i18n.changeLanguage('es');

      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={makeMed({ ...PAST_DOSE, discontinued_at: '2026-07-01T12:00:00Z' })}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );

      expect(screen.getByRole('button', { name: 'Marcar Metformin como tomado' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Omitir dosis' })).toBeInTheDocument();
    });
  });

  // ==========================================================================
  // FOOTER CONVENTION (M2) — ONE row: Delete first (far left, mr-auto, quiet danger text), the other
  // actions grouped right, the one filled button LAST. Delete is never filled or outlined.
  // ==========================================================================
  describe('footer convention', () => {
    // ONE filled button per screen (owner one-accent rule): `bg-primary-fill` is the only filled
    // background. Exact token match: a ghost button's `hover:bg-moss-soft` would satisfy
    // a naive substring regex.
    function isFilled(button: HTMLElement): boolean {
      return button.className.split(/\s+/).includes('bg-primary-fill');
    }
    function filledButtons(): HTMLElement[] {
      return screen.getAllByRole('button').filter(isFilled);
    }
    // Every button in the one row, DOM order, INCLUDING Delete (first).
    function labels(): string[] {
      return within(screen.getByTestId('event-detail-actions'))
        .queryAllByRole('button')
        .map((b) => b.textContent ?? '');
    }
    function deleteButton(): HTMLElement {
      return within(screen.getByTestId('event-detail-actions')).getByRole('button', { name: 'Delete' });
    }
    function expectDeleteFarLeft(): void {
      const row = screen.getByTestId('event-detail-actions');
      const del = deleteButton();
      expect(row.firstElementChild).toBe(del);
      expect(del).toHaveClass('mr-auto', 'bg-transparent', 'text-terracotta-deep', 'min-h-[48px]');
      expect(row).toHaveClass('w-full', 'flex-wrap', 'justify-end');
      // Below 480px the row stacks reversed: the FIRST child (Delete) is the LAST item visually.
      expect(row.className).toContain('max-[479px]:flex-col-reverse');
      // The row is flat: only buttons, no divider or border element between Delete and the rest.
      // (The one locked-record line, when present, is the only non-button child: plain text, no divider.)
      expect(
        Array.from(row.children).every(
          (c) => c.tagName === 'BUTTON' || c.getAttribute('data-testid') === 'event-detail-locked-hint'
        )
      ).toBe(true);
      expect(row.className).not.toMatch(/(^|\s)(border|divide)-?/);
      // N2: never filled, never outlined, never next to the filled primary.
      expect(isFilled(del)).toBe(false);
      expect(del.className).not.toMatch(/(^|\s)border-/);
      expect(del.className).not.toContain('border-[1.5px]');
      const buttons = within(row).getAllByRole('button');
      const filledIdx = buttons.findIndex(isFilled);
      if (filledIdx >= 0 && buttons.length > 2) {
        expect(Math.abs(filledIdx - buttons.indexOf(del))).toBeGreaterThan(1);
      }
    }
    const task = (over: Partial<CalendarEvent> = {}): CalendarEvent =>
      makeMed({
        id: 't-open',
        event_type: 'task',
        title: 'Pick up prescription',
        medication_name: null,
        medication_dosage: null,
        completed_at: null,
        ...over,
      });
    function renderActions(event: CalendarEvent): void {
      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={event}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );
    }

    it('a medication dose in its confirm window: row = Delete, Edit, Discontinue, Skip dose, Taken (the one filled, last)', () => {
      renderActions(makeMed({ scheduled_date: '2020-01-02', scheduled_time: '08:00:00' }));

      expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
      expect(labels()).toEqual(['Delete', 'Edit', 'Discontinue', 'Skip dose', 'Taken']);
      expectDeleteFarLeft();
      const filled = filledButtons();
      expect(filled).toHaveLength(1);
      // The visible word is Today's "Taken" (1.4.0 owner decision); its name is the action.
      expect(filled[0]).toHaveTextContent(/^Taken$/);
      expect(filled[0]).toHaveAccessibleName('Mark Metformin as taken');
      const buttons = within(screen.getByTestId('event-detail-actions')).getAllByRole('button');
      expect(buttons[buttons.length - 1]).toBe(filled[0]);
    });

    it('an open task: row = Delete, Edit, Done (the one filled, last)', () => {
      renderActions(task());
      expect(labels()).toEqual(['Delete', 'Edit', 'Done']);
      expectDeleteFarLeft();
      expect(filledButtons().map((b) => b.textContent)).toEqual(['Done']);
    });

    it('an open appointment keeps its "Mark complete" wording', () => {
      renderActions(task({ event_type: 'appointment', title: 'Cardiology' }));
      expect(labels()).toEqual(['Delete', 'Edit', 'Mark complete']);
      expectDeleteFarLeft();
      expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    });

    it('a completed task has NO filled button; Delete alone, the quiet danger text button', () => {
      renderActions(task({ id: 't-done', completed_at: '2026-07-29T15:00:00Z' }));

      expect(filledButtons()).toHaveLength(0);
      // Edit is locked and there is nothing to complete: Delete is the only button.
      expect(labels()).toEqual(['Delete']);
      expectDeleteFarLeft();
    });

    it('a medication outside its window shows Delete, Edit, Discontinue and nothing filled', () => {
      renderActions(makeMed({ scheduled_date: '2099-01-01' }));
      expect(labels()).toEqual(['Delete', 'Edit', 'Discontinue']);
      expect(filledButtons()).toHaveLength(0);
      expectDeleteFarLeft();
    });

    // N2 for every event type: Delete is first, quiet, never filled/outlined, never beside the primary.
    it.each([
      ['medication', makeMed({ scheduled_date: '2020-01-02', scheduled_time: '08:00:00' })],
      ['task', task()],
      ['appointment', task({ event_type: 'appointment', title: 'Cardiology' })],
    ] as const)('N2 (%s): Delete is first, never filled/outlined, never beside the primary', (_t, event) => {
      renderActions(event);
      expectDeleteFarLeft();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // FOCUS MUST NOT FALL OUT OF THE DIALOG WHEN "MARK COMPLETE" UNMOUNTS.
  //
  // Mark complete is the FIRST control in this modal that disappears while the
  // modal STAYS OPEN — every other action (Edit, Delete, Discontinue, the dose
  // confirms) closes the detail modal, and Modal's cleanup restores focus to
  // the trigger on the way out (Modal.tsx `previouslyFocused?.focus()`).
  //
  // Here nothing closes. `canComplete` flips false the instant the local stamp
  // commits, React removes the button the user just activated, and focus falls
  // to `document.body`. Modal listens for keys with `onKeyDown` ON THE DIALOG
  // SUBTREE (Modal.tsx), not on `document`, so once focus is on body:
  //   - Escape no longer closes the dialog, and
  //   - the Tab trap is dead — the next Tab lands on the page behind the
  //     backdrop, which is NOT aria-hidden or inert (aria-modal="true" is the
  //     only background suppression the shell has; see Modal.tsx).
  // Modal's focus effect deliberately runs only on open ("re-running would
  // steal focus back mid-edit"). Its recovery would now park focus on the
  // dialog PANEL, which is a floor, not an answer: this row moves focus
  // somewhere that says what changed.
  //
  // This is inherent to the completion rendering at all — wiring only
  // `onCompleted` and dropping the local latch produces the identical unmount.
  // ──────────────────────────────────────────────────────────────────────────
  describe('keyboard focus survives the completion (WCAG 2.4.3 / 2.1.2)', () => {
    const openTask = (): CalendarEvent =>
      makeMed({
        id: 't-solo',
        event_type: 'task',
        title: 'Pick up prescription',
        medication_name: null,
        medication_dosage: null,
        parent_event_id: null,
        completed_at: null,
      });

    // The real composition: EventDetailModal drops this component into the
    // shared Modal's `footer` slot, so the assertions below are about the
    // dialog the caregiver is actually standing in.
    function renderInDialog(onClose: () => void): void {
      render(
        <Modal
          title="Pick up prescription"
          onClose={onClose}
          closeLabel="Close"
          footer={
            <EventDetailActions
              circleId="circle-1"
              careRecipientTimezone="America/New_York"
              onConfirmDose={vi.fn()}
              event={openTask()}
              onEdit={vi.fn()}
              onDelete={vi.fn()}
              onDiscontinue={vi.fn()}
            />
          }
        >
          <p>Task details</p>
        </Modal>
      );
    }

    it('leaves focus inside the dialog after Mark complete unmounts itself', async () => {
      const user = userEvent.setup();
      renderInDialog(vi.fn());

      await user.click(screen.getByRole('button', { name: 'Done' }));
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
      );

      const dialog = screen.getByRole('dialog');
      expect(document.activeElement).not.toBe(document.body);
      expect(dialog.contains(document.activeElement)).toBe(true);
    });

    it('Escape still closes the dialog after completing — the key handler is on the dialog subtree', async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      renderInDialog(onClose);

      await user.click(screen.getByRole('button', { name: 'Done' }));
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
      );

      await user.keyboard('{Escape}');
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('does NOT park focus on the destructive Delete — completing must not arm a delete', async () => {
      const user = userEvent.setup();
      renderInDialog(vi.fn());

      await user.click(screen.getByRole('button', { name: 'Done' }));
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
      );

      expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Delete' }));
    });

    // THE OTHER control this component can retire in place is the reactivate
    // flow's `locallyReactivated`. It does NOT have this trap, and this test
    // is the proof rather than an assumption — it passes without the fix
    // above, because the reactivate happens inside a ConfirmDialog, which is
    // itself a Modal: closing it runs Modal's unmount cleanup
    // (`previouslyFocused?.focus()`), handing focus back to the MoreMenu
    // trigger that opened it — a trigger that still exists, since a reactivated
    // medication still has three overflow items. `locallyReactivated` only
    // relabels a menu item; it unmounts nothing that holds focus.
    it('the reactivate flow does NOT drop focus — its ConfirmDialog restores it on close', async () => {
      const user = userEvent.setup();
      render(
        <Modal
          title="Metformin"
          onClose={vi.fn()}
          closeLabel="Close"
          footer={
            <EventDetailActions
              circleId="circle-1"
              careRecipientTimezone="America/New_York"
              onConfirmDose={vi.fn()}
              event={makeMed({ discontinued_at: '2026-07-01T12:00:00Z' })}
              onEdit={vi.fn()}
              onDelete={vi.fn()}
              onDiscontinue={vi.fn()}
            />
          }
        >
          <p>Medication details</p>
        </Modal>
      );
      await user.click(screen.getByRole('button', { name: 'Edit' }));
      // The confirm is the topmost dialog (the footer's own Reactivate toggle is visible too).
      const confirm = screen.getAllByRole('dialog').at(-1) as HTMLElement;
      await user.click(within(confirm).getByRole('button', { name: 'Reactivate' }));

      await waitFor(() => expect(statusMutateAsync).toHaveBeenCalledTimes(1));
      const dialog = screen.getByRole('dialog');
      expect(dialog.contains(document.activeElement)).toBe(true);
      // The confirm restores focus to the control that opened it: the visible Edit button.
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit' }));
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // MARK COMPLETE IS A MUTATION-FIRING BUTTON AND NEEDS THE SYNCHRONOUS GUARD.
  //
  // `disabled={completeEvent.isPending}` is the exact pattern
  // `useGuardedSubmit`'s docstring was written to condemn: `isPending` is
  // state, committed a render AFTER the click, so two clicks dispatched in the
  // same tick both re-enter `handleComplete` with the flag still false.
  //
  // The damage is not the second POST (the route resolves it to the same row)
  // — it is that `Analytics.taskCompleted` / `appointmentCompleted` fires
  // twice (useCalendarEvents), and completion counts are this product's
  // retention signal.
  //
  // `clickTwice` dispatches both clicks inside ONE `act()` with no await.
  // Two `userEvent.click()` calls would NOT reproduce this: userEvent awaits,
  // React commits, and the button is disabled before the second click lands —
  // so a state-flag "fix" would pass such a test while the real bug shipped.
  // ──────────────────────────────────────────────────────────────────────────
  describe('double-submit guard on Mark complete', () => {
    it('two clicks in ONE tick post exactly ONE completion', async () => {
      // A request still in flight when the second click arrives — a resolved
      // mock would free the guard on the next microtask and pass for the wrong
      // reason.
      completeMutateAsync.mockReturnValue(neverSettles());

      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={makeMed({
            id: 't-solo',
            event_type: 'task',
            title: 'Pick up prescription',
            medication_name: null,
            medication_dosage: null,
            parent_event_id: null,
            completed_at: null,
          })}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
        />
      );

      await clickTwice(screen.getByRole('button', { name: 'Done' }));

      expect(completeMutateAsync).toHaveBeenCalledTimes(1);
    });
  });

  // 1.4.3 audit item 6: "Mark complete" from the detail view retries quietly like the Tasks list.
  describe('quiet retry of Done from the detail view', () => {
    const network = { isAxiosError: true, code: 'ERR_NETWORK', message: 'Network Error' };
    const task = () =>
      makeMed({
        id: 't-1',
        event_type: 'task',
        title: 'Water the plants',
        medication_name: null,
        medication_dosage: null,
        completed_at: null,
      });
    const renderTask = (onCompleted = vi.fn()) => {
      render(
        <EventDetailActions
          circleId="circle-1"
          careRecipientTimezone="America/New_York"
          onConfirmDose={vi.fn()}
          event={task()}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onDiscontinue={vi.fn()}
          onCompleted={onCompleted}
        />
      );
      return onCompleted;
    };
    beforeEach(() => {
      __resetWriteRetryForTests();
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      __resetWriteRetryForTests();
      vi.useRealTimers();
    });

    it('a network failure is queued (no error shown), then the resend lands and the toast shows', async () => {
      completeMutateAsync.mockRejectedValueOnce(network).mockResolvedValue({ completed_at: '2026-07-29T12:00:00Z' });
      vi.mocked(apiClient.get).mockResolvedValue({ success: true, data: { events: [] } } as never);
      const onCompleted = renderTask();
      await act(async () => {
        screen.getByRole('button', { name: 'Done' }).click();
      });
      await waitFor(() => expect(hasWriteRetry('task_complete:circle-1:t-1:')).toBe(true));
      expect(showToast).not.toHaveBeenCalledWith(expect.anything(), 'error');
      expect(onCompleted).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_500);
      });
      expect(completeMutateAsync).toHaveBeenCalledTimes(2);
      expect(onCompleted).toHaveBeenCalledTimes(1);
      expect(showToast).toHaveBeenCalledWith(expect.any(String), 'success');
    });

    it('NEGATIVE: a refusal (403) is NOT queued; nothing is resent', async () => {
      completeMutateAsync.mockRejectedValue({ success: false, error: { code: 'VIEW_ONLY', message: 'x' } });
      renderTask();
      await act(async () => {
        screen.getByRole('button', { name: 'Done' }).click();
      });
      await waitFor(() => expect(completeMutateAsync).toHaveBeenCalledTimes(1));
      expect(hasWriteRetry('task_complete:circle-1:t-1:')).toBe(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(completeMutateAsync).toHaveBeenCalledTimes(1);
    });
  });
});
