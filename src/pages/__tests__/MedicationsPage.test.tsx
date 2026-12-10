import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '@/i18n';
import MedicationsPage from '../MedicationsPage';
import type { CalendarEvent } from '@/api/calendarEvents';
import { getDateInTimezone } from '@/utils/timezone';
import { addDaysToIsoDay } from '@/utils/recipientEventDate';

// Pin the "device" timezone. A rendered time is labelled with the care
// recipient's zone only when the VIEWER is elsewhere, so without this the
// assertions below would depend on the machine running the suite (the dev
// machine is America/Denver; CI is not). Only getDeviceTimezone reads
// resolvedOptions — format/formatToParts are unaffected.
vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
  timeZone: 'America/Denver',
} as Intl.ResolvedDateTimeFormatOptions);


// Stage 17 — MedicationsPage tests: Active/Inactive split from a mixed roster,
// inactive section only when non-empty, and the reactivate-first guard when
// editing an inactive medication.

const mockUseMedicationRoster = vi.fn();
const mockStatusMutateAsync = vi.fn();
const mockUseCircle = vi.fn();

// Quiet-circle back-off (1.4.2): the read answers "not paused" unless a test says otherwise.
vi.mock('@/hooks/useDoseAlerts', () => ({
  useDoseAlerts: vi.fn(() => ({
    state: { paused: false, paused_since: null, answer: null, can_answer: false },
    settled: true,
    isError: false,
    refetch: vi.fn(),
  })),
  useAnswerDoseAlerts: vi.fn(() => ({ mutateAsync: vi.fn(), isPending: false })),
}));
vi.mock('@/hooks/useCalendarEvents', () => ({
  useMedicationRoster: (circleId: string) => mockUseMedicationRoster(circleId),
}));
// Reactivate-before-edit goes out as the normal per-row request (owner decision 2026-12-03).
vi.mock('@/api/calendarEvents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/calendarEvents')>();
  return { ...actual, setMedicationStatus: (...args: unknown[]) => mockStatusMutateAsync(...args) };
});

vi.mock('@/hooks/useCircle', () => ({
  useCircle: (circleId: string) => mockUseCircle(circleId),
}));

// The History tab's two queries. Pinned so this page test needs no
// QueryClientProvider; the History tab's own behaviour is covered by
// AdherenceHero / HistoryList / MedicationFilter's tests.
const mockUseMedicationConfirmations = vi.fn();
const mockUseAdherenceReport = vi.fn();
vi.mock('@/hooks/useMedConfirmation', () => ({
  useMedicationConfirmations: (circleId: string, params: unknown, options: unknown) =>
    mockUseMedicationConfirmations(circleId, params, options),
  useAdherenceReport: (circleId: string, period: string) =>
    mockUseAdherenceReport(circleId, period),
  // The 7-day summary line that moved here from the Overview.
  useWeeklyAdherence: (circleId: string) => mockUseWeeklyAdherence(circleId),
}));
const mockUseWeeklyAdherence = vi.fn((_circleId?: string) => ({
  data: undefined as { scheduled: number; adherence_rate: number; daily_breakdown: unknown[] } | undefined,
  isError: false,
}));

// The viewer's 12h/24h clock. The real hook reads the shared currentUser React
// Query — pin it so this page test needs no QueryClientProvider and the
// schedule line is deterministic instead of following navigator.language.
const mockUseHourCycle = vi.fn();
vi.mock('@/hooks/useHourCycle', () => ({
  useHourCycle: () => mockUseHourCycle(),
}));

// As-needed (PRN): the summary read and the give flow need a QueryClient; pinned
// here the same way. Their own behaviour is covered by AsNeeded*.test.tsx.
const mockSummaries = vi.fn();
// The History tab's circle-wide dose read (PRN rows merged into the day groups).
const mockCircleDoses = vi.fn(() => ({ doses: [] as unknown[] }));
vi.mock('@/hooks/useAsNeeded', () => ({
  useAsNeededSummaries: () => mockSummaries(),
  useCircleAsNeededDoses: () => mockCircleDoses(),
}));
const mockRequestGive = vi.fn();
vi.mock('@/components/meds/useAsNeededGive', () => ({
  useAsNeededGive: () => ({
    requestGive: mockRequestGive,
    pending: {},
    inFlight: {},
    undo: vi.fn(),
    dialogs: null,
  }),
}));
vi.mock('@/components/meds/DoseHistoryModal', () => ({
  DoseHistoryModal: ({ name }: { name: string }) => (
    <div role="dialog" aria-label="dose-history-modal">
      history-{name}
    </div>
  ),
}));

const showToast = vi.fn();
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast }) };
});

// Stub the write modals — assert open/close via sentinels, not the real forms.
vi.mock('@/components/calendar/AddEventModal', () => ({
  AddEventModal: ({ event, entry }: { event?: CalendarEvent | null; entry?: string }) => (
    <div role="dialog" aria-label="add-event-modal" data-entry={entry}>
      {event ? `editing-${event.id}` : 'creating'}
    </div>
  ),
}));
vi.mock('@/components/calendar/DeleteEventDialog', () => ({
  // `doseScoped` is echoed so the card-delete wiring (audit #1) is asserted:
  // `undefined` would mean the dialog's default (true → dose picker).
  DeleteEventDialog: ({ event, doseScoped }: { event: CalendarEvent; doseScoped?: boolean }) => (
    <div role="dialog" aria-label="delete-event-dialog">
      deleting-{event.id}-doseScoped-{String(doseScoped)}
    </div>
  ),
}));
vi.mock('@/components/calendar/DiscontinueMedDialog', () => ({
  DiscontinueMedDialog: ({
    event,
    events,
    groupInactive,
  }: {
    event: CalendarEvent;
    events?: CalendarEvent[];
    groupInactive?: boolean;
  }) => (
    <div role="dialog" aria-label="discontinue-med-dialog">
      status-{event.id}-roster-{events?.length ?? 0}-group-inactive-{String(groupInactive)}
    </div>
  ),
}));

function makeMed(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'm-1',
    circle_id: 'circle-1',
    event_type: 'medication',
    title: 'Metformin',
    medication_name: 'Metformin',
    medication_dosage: '500 mg',
    discontinued_at: null,
    scheduled_date: '2026-07-29',
    scheduled_time: '08:00:00',
    recurrence_rule: 'daily',
    parent_event_id: null,
    created_at: '2026-06-01T00:00:00Z',
    updated_at: '2026-06-01T00:00:00Z',
    ...overrides,
  } as CalendarEvent;
}

const activeMed = makeMed({ id: 'active-1' });
const inactiveMed = makeMed({
  id: 'inactive-1',
  title: 'Lisinopril',
  medication_name: 'Lisinopril',
  medication_dosage: '10 mg',
  discontinued_at: '2026-07-01T12:00:00Z',
});

function rosterResult(events: CalendarEvent[], overrides: Record<string, unknown> = {}) {
  return {
    events,
    data: events,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
    ...overrides,
  };
}

function renderPage(entry = '/circles/circle-1/meds') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/circles/:circleId/meds" element={<MedicationsPage />} />
      </Routes>
    </MemoryRouter>
  );
}

/**
 * The roster's three actions moved behind ONE overflow menu (spec §6.4), so
 * every action assertion is now "open this medication's menu, then choose".
 * The trigger is named after the medication — that name is the only thing
 * telling two identical "Edit" items apart.
 */
async function chooseAction(
  user: ReturnType<typeof userEvent.setup>,
  medication: string,
  action: string
) {
  await user.click(screen.getByRole('button', { name: `More actions for ${medication}` }));
  await user.click(screen.getByRole('menuitem', { name: action }));
}

/**
 * A tab of the PAGE's own Medications · History control.
 *
 * Scoped by tablist: `CareTabs` sits right above it with its own "Medications"
 * tab (Calendar · Meds · Tasks · Notes), so an unscoped query for that name
 * matches two controls that navigate to different places.
 */
function pageTab(name: 'Medications' | 'History'): HTMLElement {
  return within(screen.getByRole('tablist', { name: 'Medications' })).getByRole('tab', { name });
}

/** One history row, enough for the filter menu to name a medication. */
function conf(id: string, medication: string) {
  return {
    id,
    event_id: id,
    circle_id: 'circle-1',
    confirmed_by: 'u1',
    confirmed_at: '2026-09-05T14:00:00Z',
    status: 'taken' as const,
    scheduled_time: '08:00:00',
    confirmed_by_user: { email: 'ana@example.com', first_name: 'Ana', last_name: 'Ruiz' },
    event: {
      id,
      title: medication,
      medication_name: medication,
      medication_dosage: '5 mg',
      scheduled_date: '2026-09-05',
    },
  };
}

function historyPage(confirmations: ReturnType<typeof conf>[]) {
  return {
    data: { confirmations, hasMore: false },
    isPending: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUseHourCycle.mockReturnValue('12h');
  mockSummaries.mockReturnValue({ summaries: {}, isSuccess: true });
  mockUseCircle.mockReturnValue({ canEdit: true, timezone: 'America/New_York' });
  mockUseMedicationRoster.mockReturnValue(rosterResult([activeMed, inactiveMed]));
  mockStatusMutateAsync.mockResolvedValue({ discontinued: false, affected_count: 1, series_count: 1 });
  mockUseMedicationConfirmations.mockReturnValue({
    data: { confirmations: [], hasMore: false },
    isPending: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  });
  mockUseAdherenceReport.mockReturnValue({ data: undefined, isPending: false, isError: false });
});

describe('MedicationsPage', () => {
  it('renders Active and Inactive sections from a mixed roster', () => {
    renderPage();

    // 08:00 is the MORNING group (simple UI: groups by the dose's own time).
    const activeSection = screen.getByRole('region', { name: 'Morning' });
    expect(within(activeSection).getByText('Metformin')).toBeInTheDocument();

    const inactiveSection = screen.getByRole('region', { name: 'Inactive / Past medications' });
    expect(within(inactiveSection).getByText('Lisinopril')).toBeInTheDocument();
    expect(within(inactiveSection).getByText('Inactive')).toBeInTheDocument();
  });

  // THE ROSTER/CALENDAR DISTINCTION. This page is the one web surface that
  // fetches with `includeDiscontinued=true`, so it can hold occurrences that
  // were never DUE — a confirm on one of those is exactly the 409 the backend
  // still returns. It therefore carries NO dose-confirmation control, on either
  // section, while calendar surfaces (which fetch due-only) do. If a "Mark
  // taken" ever appears here, that predicate has been broken.
  it('offers no dose-confirmation control on either section — this roster is not a calendar surface', async () => {
    const user = userEvent.setup();
    renderPage();

    for (const label of ['Mark taken', 'Skip dose', 'Confirm', 'Skip', 'Taken']) {
      expect(screen.queryByRole('button', { name: label })).toBeNull();
    }
    // The dose action's current name shape ("Mark <med> as taken", 1.4.0) is absent too.
    expect(screen.queryByRole('button', { name: /as taken$/ })).toBeNull();
    // ...while the medication-level action set is intact on the inactive card.
    const inactiveSection = screen.getByRole('region', { name: 'Inactive / Past medications' });
    await user.click(
      within(inactiveSection).getByRole('button', { name: 'More actions for Lisinopril' })
    );
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Reactivate' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
    // Still no way to answer a DOSE from here.
    expect(screen.queryByRole('menuitem', { name: /taken/i })).toBeNull();
  });

  it('omits the Inactive section entirely when every med is active', () => {
    mockUseMedicationRoster.mockReturnValue(rosterResult([activeMed]));
    renderPage();

    expect(screen.getByRole('region', { name: 'Morning' })).toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: 'Inactive / Past medications' })
    ).not.toBeInTheDocument();
  });

  it('one ROW per dose time: two LINKED series of one med are a Morning row and an Evening row', () => {
    const evening = makeMed({ id: 'active-2', scheduled_time: '20:00:00', refill_group_id: 'active-1' });
    mockUseMedicationRoster.mockReturnValue(rosterResult([activeMed, evening]));
    renderPage();

    expect(screen.getAllByText('Metformin')).toHaveLength(2);
    expect(
      within(screen.getByRole('region', { name: 'Morning' })).getByText('8:00 AM')
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Evening' })).getByText('8:00 PM')
    ).toBeInTheDocument();
  });

  it('N1: Edit from the evening row of a two-time med opens the evening series', async () => {
    const user = userEvent.setup();
    const evening = makeMed({ id: 'active-2', scheduled_time: '20:00:00', refill_group_id: 'active-1' });
    mockUseMedicationRoster.mockReturnValue(rosterResult([activeMed, evening]));
    renderPage();

    const eveningRow = screen.getByRole('region', { name: 'Evening' });
    await user.click(within(eveningRow).getByRole('button', { name: 'More actions for Metformin' }));
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
    expect(screen.getByRole('dialog', { name: 'add-event-modal' })).toHaveTextContent('editing-active-2');
  });

  it('N1: Edit from the morning row of a two-time med opens the morning series', async () => {
    const user = userEvent.setup();
    const evening = makeMed({ id: 'active-2', scheduled_time: '20:00:00', refill_group_id: 'active-1' });
    mockUseMedicationRoster.mockReturnValue(rosterResult([activeMed, evening]));
    renderPage();

    const morningRow = screen.getByRole('region', { name: 'Morning' });
    await user.click(within(morningRow).getByRole('button', { name: 'More actions for Metformin' }));
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
    expect(screen.getByRole('dialog', { name: 'add-event-modal' })).toHaveTextContent('editing-active-1');
  });

  it('Edit on an ACTIVE med opens the edit modal directly', async () => {
    const user = userEvent.setup();
    renderPage();

    await chooseAction(user, 'Metformin', 'Edit');
    const dialog = screen.getByRole('dialog', { name: 'add-event-modal' });
    expect(dialog).toHaveTextContent('editing-active-1');
  });

  it('Edit on an INACTIVE med shows the reactivate-first prompt instead of the editor', async () => {
    const user = userEvent.setup();
    renderPage();

    await chooseAction(user, 'Lisinopril', 'Edit');

    // Guard prompt, not the edit modal.
    expect(screen.queryByRole('dialog', { name: 'add-event-modal' })).not.toBeInTheDocument();
    expect(
      screen.getByText('This medication is inactive. Reactivate it to make changes.')
    ).toBeInTheDocument();

    // Confirming reactivates THIS time's series (no other linked time here, so no question).
    await user.click(screen.getByRole('button', { name: 'Reactivate' }));
    await waitFor(() =>
      expect(mockStatusMutateAsync).toHaveBeenCalledWith(expect.anything(), 'inactive-1', false, 'series')
    );
  });

  it('Discontinue opens the shared dialog with the loaded roster (whole-med semantics)', async () => {
    const user = userEvent.setup();
    renderPage();

    await chooseAction(user, 'Metformin', 'Discontinue');
    const dialog = screen.getByRole('dialog', { name: 'discontinue-med-dialog' });
    expect(dialog).toHaveTextContent('status-active-1-roster-2');
  });

  // WA3 regression: a mixed-state group (one dose time of a med discontinued,
  // a LINKED dose time of the same medication still active) must pick an ACTIVE
  // series root as its representative, and the Discontinue dialog must get
  // an explicit direction from the GROUP, not the representative's own
  // status. Before the fix, the representative-selection rule only preferred
  // "is a root" and ignored discontinued_at, so the discontinued root could
  // win the representative slot; the dialog then derived direction from that
  // stale event and silently REACTIVATED when the user clicked "Discontinue"
  // on an overall-Active card.
  it('mixed-state group: prefers an ACTIVE root as the representative and passes explicit direction', async () => {
    const user = userEvent.setup();
    // Discontinued root loaded FIRST so the old "prefer root over non-root"
    // rule (which never re-examines an existing root) would keep IT as the
    // representative even once the active root arrives.
    const discontinuedRoot = makeMed({
      id: 'root-discontinued',
      scheduled_time: '08:00:00',
      discontinued_at: '2026-07-01T12:00:00Z',
    });
    // LINKED to the stopped time: the two are ONE medication (added together).
    const activeRoot = makeMed({
      id: 'root-active',
      scheduled_time: '20:00:00',
      refill_group_id: 'root-discontinued',
    });
    mockUseMedicationRoster.mockReturnValue(rosterResult([discontinuedRoot, activeRoot]));
    renderPage();

    // Group is overall Active (at least one active event of this key) — it
    // must render in the Active section, not Inactive.
    // Only the LIVE 8pm series gets a row; the stopped 8am one leaves none.
    const activeSection = screen.getByRole('region', { name: 'Evening' });
    expect(within(activeSection).getByText('Metformin')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Morning' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: 'Inactive / Past medications' })
    ).not.toBeInTheDocument();

    // Edit targets the ACTIVE root, not the discontinued one.
    await chooseAction(user, 'Metformin', 'Edit');
    expect(screen.getByRole('dialog', { name: 'add-event-modal' })).toHaveTextContent(
      'editing-root-active'
    );

    // Discontinue passes the GROUP's inactive flag (false — overall Active),
    // not the representative event's own (also now active, since the
    // representative IS the active root — this assertion is the load-bearing
    // one: it fails if the representative ever regresses to the discontinued
    // root).
    await chooseAction(user, 'Metformin', 'Discontinue');
    const dialog = screen.getByRole('dialog', { name: 'discontinue-med-dialog' });
    expect(dialog).toHaveTextContent('status-root-active-roster-2-group-inactive-false');
  });

  it('Delete opens the shared DeleteEventDialog flow', async () => {
    const user = userEvent.setup();
    renderPage();

    await chooseAction(user, 'Metformin', 'Delete');
    const dialog = screen.getByRole('dialog', { name: 'delete-event-dialog' });
    // A CARD delete is whole-medication: doseScoped=false, so the dialog never
    // raises the dose picker anchored on the representative's start date
    // (test-gap audit #1; mobile parity).
    expect(dialog).toHaveTextContent('deleting-active-1-doseScoped-false');
  });

  it('Delete from the detail sheet is also whole-medication (doseScoped=false)', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('button', { name: /^View details for Metformin/ }));
    const sheet = await screen.findByRole('dialog');
    await user.click(within(sheet).getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'delete-event-dialog' });
    expect(dialog).toHaveTextContent('deleting-active-1-doseScoped-false');
  });

  it('hides ALL write affordances when canEdit is false', () => {
    mockUseCircle.mockReturnValue({ canEdit: false, timezone: 'America/New_York' });
    renderPage();

    expect(screen.queryByRole('button', { name: 'Add medication' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /More actions for/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
    // Read view still renders both sections.
    expect(screen.getByText('Metformin')).toBeInTheDocument();
    expect(screen.getByText('Lisinopril')).toBeInTheDocument();
  });

  it('shows the empty state when there are no medications', () => {
    mockUseMedicationRoster.mockReturnValue(rosterResult([]));
    renderPage();
    expect(screen.getByTestId('meds-start-here')).toBeInTheDocument();
    expect(screen.getByTestId('meds-empty-add')).toBeInTheDocument();
  });

  // A circle READ that fails (a removed member's 403, a 5xx) leaves `timezone` null with no
  // circle to wait for. The skeleton is only for "still loading": it must not spin forever.
  it('shows the error card with a working Retry when the CIRCLE read failed (timezone stays null)', async () => {
    const refetchCircle = vi.fn();
    mockUseCircle.mockReturnValue({
      canEdit: false,
      timezone: null,
      isLoading: false,
      isError: true,
      refetch: refetchCircle,
    });
    mockUseMedicationRoster.mockReturnValue(rosterResult([]));
    renderPage();
    expect(screen.getByText("Couldn't load medications")).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetchCircle).toHaveBeenCalledTimes(1);
  });

  it('still shows the skeleton (no error card) while the circle is merely loading', () => {
    mockUseCircle.mockReturnValue({ canEdit: false, timezone: null, isLoading: true, isError: false, refetch: vi.fn() });
    mockUseMedicationRoster.mockReturnValue(rosterResult([]));
    const { container } = renderPage();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByText("Couldn't load medications")).not.toBeInTheDocument();
  });

  // Medication-surface proof for the device-aware clock. The schedule line is
  // built by a module-level helper (formatSchedule) that takes the cycle as a
  // parameter — if that thread is ever cut, this flips back to AM/PM.
  it('renders the schedule line in the viewer’s hour cycle', () => {
    const evening = makeMed({ id: 'active-2', scheduled_time: '20:00:00' });
    mockUseMedicationRoster.mockReturnValue(rosterResult([activeMed, evening]));

    const { unmount } = renderPage();
    // The recipient's own clock, no zone suffix on the row (the header says when it differs).
    expect(screen.getByText('8:00 AM')).toBeInTheDocument();
    expect(screen.getByText('8:00 PM')).toBeInTheDocument();
    expect(screen.getAllByText('500 mg · Daily')).toHaveLength(2);
    unmount();

    mockUseHourCycle.mockReturnValue('24h');
    renderPage();
    expect(screen.getByText('08:00')).toBeInTheDocument();
    expect(screen.getByText('20:00')).toBeInTheDocument();
    expect(screen.queryByText(/8:00 PM/)).not.toBeInTheDocument();
  });

  // ── Low-stock badge (mobile parity) ──────────────────────────────────────
  // The web roster showed no stock signal at all while mobile's roster carried
  // a "Low stock · N days left" pill, so the same medication read as fine on
  // one platform and urgent on the other. The data was already on the wire —
  // `quantity_remaining` / `pills_per_day` ship on the roster response and were
  // simply never read here.
  describe('low-stock badge', () => {
    it('shows "Low stock · N days left" once supply drops under 14 days', () => {
      // 24 pills at 2/day = 12 days — under the threshold.
      mockUseMedicationRoster.mockReturnValue(
        rosterResult([makeMed({ id: 'low-1', quantity_remaining: 24, pills_per_day: 2 })])
      );
      renderPage();

      expect(screen.getByText(/Low stock · 12 days left/)).toBeInTheDocument();
    });

    it('stays silent above the threshold and when the med is not refill-tracked', () => {
      // 40 at 2/day = 20 days — comfortably stocked.
      mockUseMedicationRoster.mockReturnValue(
        rosterResult([
          makeMed({ id: 'stocked-1', quantity_remaining: 40, pills_per_day: 2 }),
          // No counters at all — the badge must not appear from nowhere, and
          // must never render as "Low stock · NaN days left".
          makeMed({ id: 'untracked-1', title: 'Aspirin', medication_name: 'Aspirin' }),
        ])
      );
      renderPage();

      expect(screen.queryByText(/Low stock/)).not.toBeInTheDocument();
      expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
    });

    it('singularises the countdown at one day left', () => {
      mockUseMedicationRoster.mockReturnValue(
        rosterResult([makeMed({ id: 'low-2', quantity_remaining: 2, pills_per_day: 2 })])
      );
      renderPage();

      expect(screen.getByText(/Low stock · 1 day left/)).toBeInTheDocument();
    });

    // REGRESSION — a multi-dose med is ONE card built from several series, and
    // only the refill-group primary row carries the bottle; its siblings are
    // written with no counter on purpose. `representativeScore` picks the
    // Edit/Delete target, which is often one of those empty siblings, so
    // reading stock off the representative hid the badge on exactly the
    // multi-dose meds that run out fastest. Stock is aggregated over the group.
    it('reads stock across the whole group, not off the representative row', () => {
      const primary = makeMed({
        id: 'multi-primary',
        // NOT a series root, so representativeScore prefers the sibling below.
        parent_event_id: 'parent-1',
        scheduled_time: '08:00:00',
        quantity_remaining: 12,
        pills_per_day: 2,
      });
      const sibling = makeMed({
        id: 'multi-sibling',
        parent_event_id: null,
        scheduled_time: '20:00:00',
        // Linked to the primary's series: one medication, one bottle.
        refill_group_id: 'parent-1',
        quantity_remaining: undefined,
        pills_per_day: undefined,
      });
      mockUseMedicationRoster.mockReturnValue(rosterResult([primary, sibling]));
      renderPage();

      // Both dose rows, and the badge sourced from the non-representative row:
      // 12 / 2 = 6 days (shown on each row of the medication).
      expect(screen.getByText('8:00 AM')).toBeInTheDocument();
      expect(screen.getByText('8:00 PM')).toBeInTheDocument();
      expect(screen.getAllByText(/Low stock · 6 days left/)).toHaveLength(2);
    });

    // A stopped medication has no future to run out in — "Low stock · 3 days
    // left" describes a schedule that no longer runs. The INACTIVE badge owns
    // this slot instead, exactly as on mobile.
    it('never marks a discontinued medication low, even with an empty bottle', () => {
      mockUseMedicationRoster.mockReturnValue(
        rosterResult([
          makeMed({
            id: 'stopped-1',
            title: 'Warfarin',
            medication_name: 'Warfarin',
            discontinued_at: '2026-07-01T12:00:00Z',
            quantity_remaining: 2,
            pills_per_day: 2,
          }),
        ])
      );
      renderPage();

      expect(screen.getByText('Inactive')).toBeInTheDocument();
      expect(screen.queryByText(/Low stock/)).not.toBeInTheDocument();
    });

    /**
     * A STOPPED MEDICATION RE-ADDED at the same name and dose. Since the link
     * rule (2026-12-02) these are TWO medications: the stopped one is hidden
     * while its active twin is listed (display only), and its frozen counter
     * can never reach the active one's badge.
     *
     * That is the exact claim the card's own comment forbids ("A STOPPED
     * MEDICATION IS NEVER LOW"), made about a bottle that is full.
     */
    it('ignores a discontinued series’ leftover count when a live one shares the card', () => {
      const stopped = makeMed({
        id: 'warfarin-stopped',
        // One LINKED medication (two dose times added together): what makes the
        // stopped time and the live one share a card. Name + dose alone never does.
        medication_group_id: 'warfarin-active',
        title: 'Warfarin',
        medication_name: 'Warfarin',
        medication_dosage: '5 mg',
        discontinued_at: '2026-07-01T12:00:00Z',
        // Four tablets were left in the old bottle when it was stopped. The
        // column never moves again — nothing decrements a stopped series.
        quantity_remaining: 4,
        pills_per_day: 1,
      });
      const reAdded = makeMed({
        id: 'warfarin-active',
        // One LINKED medication (two dose times added together): what makes the
        // stopped time and the live one share a card. Name + dose alone never does.
        medication_group_id: 'warfarin-active',
        title: 'Warfarin',
        medication_name: 'Warfarin',
        medication_dosage: '5 mg',
        discontinued_at: null,
        // A fresh 90-count bottle: three months of supply, in the house.
        quantity_remaining: 90,
        pills_per_day: 1,
      });
      mockUseMedicationRoster.mockReturnValue(rosterResult([stopped, reAdded]));
      renderPage();

      // One Active card, and no low-stock claim: 90 days of supply.
      expect(screen.queryByText('Inactive')).not.toBeInTheDocument();
      expect(screen.queryByText(/Low stock/)).not.toBeInTheDocument();
    });

    /**
     * The companion that keeps the fix from being "never aggregate": the LIVE
     * row still has to be able to raise the badge on its own.
     */
    it('still badges the live series in a mixed group when the live bottle runs low', () => {
      const stopped = makeMed({
        id: 'warfarin-stopped-2',
        // One LINKED medication (two dose times added together): what makes the
        // stopped time and the live one share a card. Name + dose alone never does.
        medication_group_id: 'warfarin-active-2',
        title: 'Warfarin',
        medication_name: 'Warfarin',
        medication_dosage: '5 mg',
        discontinued_at: '2026-07-01T12:00:00Z',
        quantity_remaining: 400,
        pills_per_day: 1,
      });
      const reAdded = makeMed({
        id: 'warfarin-active-2',
        // One LINKED medication (two dose times added together): what makes the
        // stopped time and the live one share a card. Name + dose alone never does.
        medication_group_id: 'warfarin-active-2',
        title: 'Warfarin',
        medication_name: 'Warfarin',
        medication_dosage: '5 mg',
        discontinued_at: null,
        quantity_remaining: 6,
        pills_per_day: 1,
      });
      mockUseMedicationRoster.mockReturnValue(rosterResult([stopped, reAdded]));
      renderPage();

      expect(screen.getByText(/Low stock · 6 days left/)).toBeInTheDocument();
    });

    // The badge lives in `careCardBadgeRow` — the row directly beneath the
    // name, the slot the INACTIVE badge already uses — NOT pinned to the far
    // edge of the card. Mobile's roster had it floating right, vertically
    // wedged between the drug name and the schedule line, and it read as a
    // detached, colliding mark.
    it('sits in the badge row under the name, not pinned to the edge of the card', () => {
      mockUseMedicationRoster.mockReturnValue(
        rosterResult([makeMed({ id: 'low-3', quantity_remaining: 24, pills_per_day: 2 })])
      );
      renderPage();

      const badge = screen.getByText(/Low stock · 12 days left/);
      const badgeRow = badge.parentElement as HTMLElement;
      const textColumn = badgeRow.parentElement as HTMLElement;

      // Same text column as the name; the badge row follows the name in
      // reading order, so a screen reader and the eye both get name → status.
      const name = within(textColumn).getByRole('button', {
        name: /View details for Metformin/,
      });
      const order = Array.from(textColumn.children);
      expect(order.indexOf(badgeRow)).toBeGreaterThan(order.indexOf(name));

      // Nothing pushes the badge itself to the far edge. `ml-auto` /
      // `justify-end` / `absolute` are how the mobile version ended up
      // detached.
      const cls = badge.className;
      expect(cls).not.toMatch(/\bml-auto\b/);
      expect(cls).not.toMatch(/\bjustify-end\b/);
      expect(cls).not.toMatch(/\babsolute\b/);
    });
  });

  // ── Tabs ────────────────────────────────────────────────────────────────
  //
  // MEDICATIONS · HISTORY (spec §6.4), with the choice in the URL so a reload
  // — or a shared link — lands where the caregiver was.
  describe('Medications · History tabs', () => {
    it('opens on the roster and switches to History from the segmented control', async () => {
      const user = userEvent.setup();
      renderPage();

      expect(screen.getByRole('region', { name: 'Morning' })).toBeInTheDocument();

      await user.click(screen.getByRole('tab', { name: 'History' }));

      expect(screen.queryByRole('region', { name: 'Morning' })).not.toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'History' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      // The page's own copy of the query (the filter's options) only runs once
      // the tab is actually showing. HistoryList issues the same query without
      // options — React Query dedupes the two onto one fetch.
      expect(mockUseMedicationConfirmations).toHaveBeenCalledWith(
        'circle-1',
        expect.objectContaining({ start_date: expect.any(String), end_date: expect.any(String) }),
        { enabled: true }
      );
    });

    it('restores the History tab from ?tab=history on first render', () => {
      renderPage('/circles/circle-1/meds?tab=history');

      expect(screen.getByRole('tab', { name: 'History' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      expect(screen.queryByRole('region', { name: 'Active' })).not.toBeInTheDocument();
      expect(screen.getByText('No medication history')).toBeInTheDocument();
    });

    it('leaves the history queries idle while the roster tab is showing', () => {
      renderPage();
      expect(mockUseMedicationConfirmations).toHaveBeenLastCalledWith(
        'circle-1',
        expect.anything(),
        { enabled: false }
      );
    });

    it('asks the confirmations endpoint for the last 30 days in the CIRCLE timezone', () => {
      // Kiritimati is UTC+14 — a zone where the recipient's "today" is a
      // different calendar day from the viewer's for ten hours out of every
      // twenty-four. Reading the window off the device would silently shift it.
      mockUseCircle.mockReturnValue({ canEdit: true, timezone: 'Pacific/Kiritimati' });
      renderPage('/circles/circle-1/meds?tab=history');

      const params = mockUseMedicationConfirmations.mock.calls.at(-1)?.[1] as {
        start_date: string;
        end_date: string;
      };
      const expectedEnd = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Pacific/Kiritimati',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
      expect(params.end_date).toBe(expectedEnd);
      // 29 days back plus today = the 30 local days the adherence hero reports.
      const spanDays =
        (Date.parse(`${params.end_date}T00:00:00Z`) -
          Date.parse(`${params.start_date}T00:00:00Z`)) /
        86400000;
      expect(spanDays).toBe(29);
    });
  });

  // A FILTER THAT AGES OUT MUST NOT STAY ON SILENTLY.
  //
  // The filter holds a medication NAME and the options come from the loaded
  // 30-day history. When a medication scrolls out of that window the name is
  // still selected with no option to match it, so the trigger falls back to
  // "All medications" while the list is STILL filtering by the vanished name —
  // Tapping a dose in History opens THAT medication's history (mobile parity):
  // as-needed -> its dose log; scheduled -> the list narrowed to it.
  describe('History rows open their medication\'s history', () => {
    const prn = {
      id: 'd1',
      event_id: 'prn-1',
      circle_id: 'circle-1',
      given_at: '2026-09-05T15:00:00Z',
      given_by: 'u1',
      note: null,
      created_at: '2026-09-05T15:00:00Z',
      removed_at: null,
      removed_by: null,
      given_by_user: { id: 'u1', first_name: 'Jennie', last_name: null },
      removed_by_user: null,
      event: { id: 'prn-1', title: 'Ibuprofen', medication_name: 'Ibuprofen', medication_dosage: '200 mg' },
    };
    // A return value outlives vi.clearAllMocks: put the empty dose read back.
    afterEach(() => {
      mockCircleDoses.mockReturnValue({ doses: [] });
    });

    it('an as-needed dose opens its dose history, even off the roster', async () => {
      const user = userEvent.setup();
      mockUseMedicationConfirmations.mockReturnValue(historyPage([conf('c1', 'Metformin')]));
      mockCircleDoses.mockReturnValue({ doses: [prn] });
      renderPage('/circles/circle-1/meds?tab=history');

      await user.click(screen.getByRole('button', { name: 'View history for Ibuprofen' }));
      expect(screen.getByRole('dialog', { name: 'dose-history-modal' })).toHaveTextContent(
        'history-Ibuprofen'
      );
    });

    it('a scheduled dose narrows History to that medication; "Back to all history" clears it', async () => {
      const user = userEvent.setup();
      mockUseMedicationConfirmations.mockReturnValue(
        historyPage([conf('c1', 'Metformin'), conf('c2', 'Warfarin')])
      );
      renderPage('/circles/circle-1/meds?tab=history');

      await user.click(screen.getByRole('button', { name: 'View history for Warfarin' }));
      expect(screen.getByRole('button', { name: 'Filter by: Warfarin' })).toHaveTextContent(
        'Showing: Warfarin'
      );
      expect(screen.queryByText('Metformin')).toBeNull();
      // Already narrowed to Warfarin: its row no longer offers to go there.
      expect(screen.queryByRole('button', { name: 'View history for Warfarin' })).toBeNull();

      await user.click(screen.getByRole('button', { name: 'Back to all history' }));
      expect(screen.getByRole('button', { name: 'Filter by: All medications' })).toBeInTheDocument();
      expect(screen.getByText('Metformin')).toBeInTheDocument();
    });
  });

  // an empty history under a control that says nothing is filtered.
  describe('a filter whose medication ages out', () => {
    it('resets to All medications, and the list stops filtering', async () => {
      const user = userEvent.setup();
      mockUseMedicationConfirmations.mockReturnValue(
        historyPage([conf('c1', 'Metformin'), conf('c2', 'Warfarin')])
      );
      renderPage('/circles/circle-1/meds?tab=history');

      await user.click(screen.getByRole('button', { name: 'Filter by: All medications' }));
      await user.click(screen.getByRole('menuitem', { name: 'Warfarin' }));

      expect(screen.getByRole('button', { name: 'Filter by: Warfarin' })).toBeInTheDocument();
      expect(screen.queryByText('Metformin')).toBeNull();

      // Warfarin's last dose ages past the window.
      mockUseMedicationConfirmations.mockReturnValue(historyPage([conf('c1', 'Metformin')]));
      await user.click(pageTab('Medications'));
      await user.click(pageTab('History'));

      expect(
        screen.getByRole('button', { name: 'Filter by: All medications' })
      ).toBeInTheDocument();
      // …and the list is genuinely unfiltered, not filtered by a ghost.
      expect(screen.getByText('Metformin')).toBeInTheDocument();
      expect(screen.queryByText('No medication history')).toBeNull();
    });

    it('keeps a filter that is still in the options', async () => {
      const user = userEvent.setup();
      mockUseMedicationConfirmations.mockReturnValue(
        historyPage([conf('c1', 'Metformin'), conf('c2', 'Warfarin')])
      );
      renderPage('/circles/circle-1/meds?tab=history');

      await user.click(screen.getByRole('button', { name: 'Filter by: All medications' }));
      await user.click(screen.getByRole('menuitem', { name: 'Warfarin' }));

      await user.click(pageTab('Medications'));
      await user.click(pageTab('History'));

      expect(screen.getByRole('button', { name: 'Filter by: Warfarin' })).toBeInTheDocument();
    });

    // An empty option list mid-fetch is not an aged-out filter. Resetting on it
    // would clear the reader's choice on every refetch — so the choice has to
    // SURVIVE a pending frame and still be there when the rows come back.
    it('survives a refetch instead of resetting on the empty frame', async () => {
      const user = userEvent.setup();
      const loaded = historyPage([conf('c1', 'Metformin'), conf('c2', 'Warfarin')]);
      mockUseMedicationConfirmations.mockReturnValue(loaded);
      renderPage('/circles/circle-1/meds?tab=history');

      await user.click(screen.getByRole('button', { name: 'Filter by: All medications' }));
      await user.click(screen.getByRole('menuitem', { name: 'Warfarin' }));

      // Refetch: no data for a frame…
      mockUseMedicationConfirmations.mockReturnValue({
        ...historyPage([]),
        isPending: true,
        data: undefined,
      });
      await user.click(pageTab('Medications'));
      await user.click(pageTab('History'));

      // …then the same rows return. Warfarin must still be the filter: if the
      // effect had reset on the empty frame, this would read "All medications".
      mockUseMedicationConfirmations.mockReturnValue(loaded);
      await user.click(pageTab('Medications'));
      await user.click(pageTab('History'));

      expect(screen.getByRole('button', { name: 'Filter by: Warfarin' })).toBeInTheDocument();
    });
  });

  // ── Accessibility ───────────────────────────────────────────────────────
  describe('heading outline', () => {
    // The masthead title is the page's h1 and the day groups inside the list
    // are h3, so without a heading for the TAB itself the History view jumped
    // h1 -> h3: an axe `heading-order` violation, and a screen-reader user
    // navigating by heading arrived at "Today" with nothing naming the list.
    it('gives the History tab an h2 between the page title and the day groups', () => {
      renderPage('/circles/circle-1/meds?tab=history');

      const heading = screen.getByRole('heading', { level: 2, name: 'Medication history' });
      // Visually hidden: the segmented control right above already says
      // "History" on screen, so this is outline structure, not a second title.
      expect(heading.className).toContain('sr-only');
    });

    // The roster tab needs no equivalent — its section headers already ARE the
    // h2 level, and a second one would be noise.
    it('uses the time-of-day / INACTIVE section headers as the roster tab’s h2s', () => {
      renderPage();

      expect(
        screen.getByRole('heading', { level: 2, name: 'Morning' })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { level: 2, name: 'Medication history' })
      ).toBeNull();
    });
  });

  // The detail sheet printed the recurrence twice: the page handed it the roster's
  // full schedule line ("8:00 AM · Daily") right above its own Repeat row. The
  // page now passes the dose times alone, so the recurrence appears once.
  it('opens the detail sheet with the recurrence shown once, in its Repeat row', async () => {
    renderPage();

    await userEvent.click(screen.getByRole('button', { name: 'View details for Metformin' }));
    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getAllByText(/\bDaily\b/)).toHaveLength(1);
    expect(within(dialog).queryByText(/·\s*Daily/)).toBeNull();
  });

  // WCAG 2.5.5 / 2.5.8. The name is the card's only way into the medication and
  // it used to be the bare title's own text box — a ~21px strip to hit exactly.
  it('gives the medication name a 44px-tall target spanning the name column', () => {
    renderPage();

    const name = screen.getByRole('button', { name: 'View details for Metformin' });
    expect(name.className).toContain('min-h-[44px]');
    // Full width of the name column, so a short name is no harder to hit than
    // a long one, and centred so the type metrics do not move.
    expect(name.className).toContain('w-full');
    expect(name.className).toContain('items-center');
    // …and it is still the same 16/500 title, not a resized one.
    expect(name.className).toContain('text-md');
  });

  // ── Narrow viewport (390px) ─────────────────────────────────────────────
  //
  // The three inline action pills are what broke this row at phone width: the
  // name column had nothing telling it it could shrink, so the pills pushed it
  // wider than the card. One menu button replaces them, and the two classes
  // below are the contract that keeps the row intact.
  it('keeps the name column shrinkable and the menu button fixed at 390px', () => {
    mockUseMedicationRoster.mockReturnValue(
      rosterResult([
        makeMed({
          id: 'long-1',
          title: 'Hydrochlorothiazide-Lisinopril',
          medication_name: 'Hydrochlorothiazide-Lisinopril',
        }),
      ])
    );
    renderPage();

    const name = screen.getByRole('button', {
      name: /View details for Hydrochlorothiazide-Lisinopril/,
    });
    const textColumn = name.parentElement as HTMLElement;
    expect(textColumn.className).toMatch(/\bmin-w-0\b/);
    expect(textColumn.className).toMatch(/\bflex-1\b/);

    const menu = screen.getByRole('button', {
      name: 'More actions for Hydrochlorothiazide-Lisinopril',
    });
    // The trigger's positioning wrapper is what carries the sizing classes.
    expect((menu.parentElement as HTMLElement).className).toMatch(/\bshrink-0\b/);
  });
});

// ── A series ENDED by its own end date is Inactive ("Ended <date>") ─────────
//
// docs/plans/meds-roster-ended-series.md. "This & future" on a recurring med
// writes `recurrence_end_date = cutoff - 1` and leaves `discontinued_at` null,
// and the roster used to bucket by `discontinued_at` alone — so a stopped med
// sat under Active until its last dose left the window, and then vanished.
// "Ended" is the Care Summary PDF's own definition (the shared
// `isMedicationSeriesEnded`), so the roster and the printout agree.
// Daily update dose rows open a medication by `?medication=<series root id>`
// (docs/plans/daily-update.md "Design v2 B2").
describe('MedicationsPage — ?medication= deep link', () => {
  it('opens that medication\'s detail (a child row\'s root id matches its card)', async () => {
    const child = makeMed({ id: 'child-9', parent_event_id: 'active-1', scheduled_date: '2026-07-30' });
    mockUseMedicationRoster.mockReturnValue(rosterResult([activeMed, child, inactiveMed]));
    renderPage('/circles/circle-1/meds?medication=active-1');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByText('Metformin').length).toBeGreaterThan(0);
    expect(showToast).not.toHaveBeenCalled();
  });

  it('email_link_opened: a missing medication reports target_found false, a found one true', async () => {
    const { Analytics } = await import('@/lib/analytics');
    const { __resetEmailLinkLandingForTests } = await import('@/lib/emailLinkLanding');
    __resetEmailLinkLandingForTests();
    const spy = vi.spyOn(Analytics, 'emailLinkOpened').mockImplementation(() => {});
    try {
      const gone = renderPage('/circles/circle-1/meds?medication=deleted-med&src=weekly_digest');
      await screen.findByTestId('removed-state');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith({
        type: 'weekly_digest',
        appState: 'signed_in',
        landed: true,
        targetFound: false,
      });
      gone.unmount();

      __resetEmailLinkLandingForTests();
      spy.mockClear();
      renderPage('/circles/circle-1/meds?medication=active-1&src=weekly_digest');
      await screen.findByRole('dialog');
      expect(spy).toHaveBeenCalledWith(expect.objectContaining({ targetFound: true }));
    } finally {
      spy.mockRestore();
    }
  });

  it('an id that matches nothing: the removed state, no detail', async () => {
    renderPage('/circles/circle-1/meds?medication=deleted-med');
    const removed = await screen.findByTestId('removed-state');
    expect(within(removed).getByText('This was removed')).toBeInTheDocument();
    expect(within(removed).getByText('It was deleted or is no longer scheduled.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(showToast).not.toHaveBeenCalled();
  });
});

describe('MedicationsPage — ended series', () => {
  /** Naive YYYY-MM-DD n days from today in America/Denver (the circle zone below). */
  // Resolve TODAY in Denver first, then shift the date STRING — never shift
  // the instant with device-local `setDate`: a device-zone DST change inside
  // the shift makes it 23h/25h, which near Denver midnight lands on the wrong
  // Denver date (project timezone rule: resolve-then-shift).
  const day = (n: number) => {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
    const d = new Date(`${today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };

  beforeEach(() => {
    mockUseCircle.mockReturnValue({ canEdit: true, timezone: 'America/Denver' });
  });
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  // The default fixture dose is 08:00: its live row sits in the MORNING group.
  const activeRegion = () => screen.queryByRole('region', { name: 'Morning' });
  const inactiveRegion = () => screen.getByRole('region', { name: 'Inactive / Past medications' });

  // PORTED PROOF (scratchpad MedicationsPage.endedSeries.test.tsx): the EXACT
  // shape the live local backend returned after DELETE ?deleteScope=future on a
  // daily med started today-25 — four VIRTUAL rows today-14..today-11,
  // discontinued_at null, recurrence_end_date today-11, nothing on/after today.
  it('does not list a daily med whose recurrence_end_date is 11 days ago under Active', () => {
    const rootId = '723e58b4-d1b2-4bce-b97b-0cd0de766b08';
    const end = day(-11);
    const rows = [-14, -13, -12, -11].map((n) =>
      makeMed({
        id: `${rootId}_${day(n)}`,
        parent_event_id: rootId,
        is_virtual: true,
        scheduled_date: day(n),
        scheduled_time: '09:00:00',
        recurrence_end_date: end,
      } as Partial<CalendarEvent>)
    );
    mockUseMedicationRoster.mockReturnValue(rosterResult(rows));
    renderPage();

    const active = activeRegion();
    expect(active ? within(active).queryByText('Metformin') : null).toBeNull();
    expect(within(inactiveRegion()).getByText('Metformin')).toBeInTheDocument();
  });

  // A series ends after its end date's LAST DAY in the RECIPIENT's zone: Active
  // through the whole end date, Ended from the recipient's next day. It used to
  // end at noon UTC on the end date (6 AM in Denver, so a Denver med read
  // "Ended" all of its last day; in Auckland it stayed Active past its end).
  describe('the end date is the last ACTIVE day, in the recipient zone', () => {
    const lastDay = makeMed({
      id: 'last-day-1',
      scheduled_date: '2026-10-01',
      recurrence_end_date: '2026-10-27',
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const expectActive = (isActive: boolean) => {
      const active = activeRegion();
      if (isActive) {
        expect(active).not.toBeNull();
        expect(within(active as HTMLElement).getByText('Metformin')).toBeInTheDocument();
        expect(screen.queryByText(/Ended /)).toBeNull();
      } else {
        expect(active ? within(active).queryByText('Metformin') : null).toBeNull();
        expect(within(inactiveRegion()).getByText('Metformin')).toBeInTheDocument();
      }
    };

    it('Denver 09:00 on the end date: still Active (its last day)', () => {
      vi.useFakeTimers({ now: new Date('2026-10-27T15:00:00Z'), toFake: ['Date'] });
      mockUseMedicationRoster.mockReturnValue(rosterResult([lastDay]));
      renderPage();
      expectActive(true);
    });

    it('Denver 00:00 the day after: Ended', () => {
      vi.useFakeTimers({ now: new Date('2026-10-28T06:00:00Z'), toFake: ['Date'] });
      mockUseMedicationRoster.mockReturnValue(rosterResult([lastDay]));
      renderPage();
      expectActive(false);
    });

    it('Auckland 00:30 the day after (11:30Z on the end date): Ended', () => {
      vi.useFakeTimers({ now: new Date('2026-10-27T11:30:00Z'), toFake: ['Date'] });
      mockUseCircle.mockReturnValue({ canEdit: true, timezone: 'Pacific/Auckland' });
      mockUseMedicationRoster.mockReturnValue(rosterResult([lastDay]));
      renderPage();
      expectActive(false);
    });
  });

  const endedRoot = makeMed({
    id: 'ended-1',
    scheduled_date: '2025-11-01',
    recurrence_end_date: '2026-01-05',
  });

  it('labels an ended med "Ended <date>" under Inactive, in English', () => {
    mockUseMedicationRoster.mockReturnValue(rosterResult([endedRoot]));
    renderPage();

    const inactive = inactiveRegion();
    expect(within(inactive).getByText('Ended Jan 5, 2026')).toBeInTheDocument();
    // The discontinued wording is not reused for an end date.
    expect(within(inactive).queryByText('Inactive')).toBeNull();
  });

  it('labels an ended med "Finalizó el <date>" in Spanish', async () => {
    await i18n.changeLanguage('es');
    mockUseMedicationRoster.mockReturnValue(rosterResult([endedRoot]));
    renderPage();

    expect(screen.getByText('Finalizó el 5 ene 2026')).toBeInTheDocument();
  });

  it('folds the Ended label into the card’s accessible name', () => {
    mockUseMedicationRoster.mockReturnValue(rosterResult([endedRoot]));
    renderPage();

    expect(
      screen.getByRole('button', {
        name: 'View details for Metformin, Ended Jan 5, 2026',
      })
    ).toBeInTheDocument();
  });

  it('offers neither Reactivate nor Discontinue on an ended med — Edit and Delete stay', async () => {
    const user = userEvent.setup();
    mockUseMedicationRoster.mockReturnValue(rosterResult([endedRoot]));
    renderPage();

    await user.click(screen.getByRole('button', { name: 'More actions for Metformin' }));
    expect(screen.queryByRole('menuitem', { name: 'Reactivate' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Discontinue' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
  });

  it('Edit on an ENDED med opens the editor directly — no reactivate-first prompt', async () => {
    // Reactivating an ended series is a no-op; the guard would promise
    // "Reactivated" and leave the editor closed (mobile keys its guard on
    // discontinued_at too).
    const user = userEvent.setup();
    mockUseMedicationRoster.mockReturnValue(rosterResult([endedRoot]));
    renderPage();

    await chooseAction(user, 'Metformin', 'Edit');
    expect(screen.getByRole('dialog', { name: 'add-event-modal' })).toHaveTextContent(
      'editing-ended-1'
    );
    expect(
      screen.queryByText('This medication is inactive. Reactivate it to make changes.')
    ).toBeNull();
    expect(mockStatusMutateAsync).not.toHaveBeenCalled();
  });

  it('the detail sheet of an ended med shows the Ended badge, Edit + Delete, no status action', async () => {
    const user = userEvent.setup();
    mockUseMedicationRoster.mockReturnValue(rosterResult([endedRoot]));
    renderPage();

    await user.click(screen.getByRole('button', { name: /^View details for Metformin/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Ended Jan 5, 2026')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Reactivate' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Discontinue' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
  });

  it('orders Inactive by MOST RECENT STOP first; the discontinue day is read in the recipient zone', () => {
    const named = (id: string, name: string, extra: Partial<CalendarEvent>) =>
      makeMed({ id, title: name, medication_name: name, medication_dosage: '1 mg', ...extra });
    mockUseMedicationRoster.mockReturnValue(
      rosterResult([
        named('a', 'Alpha', { recurrence_end_date: '2026-01-01' }),
        // 03:00Z on May 2 is still MAY 1 in America/Denver — ties with Charlie,
        // and a tie keeps arrival order (Bravo arrived first).
        named('c', 'Charlie', { recurrence_end_date: '2026-05-01' }),
        named('b', 'Bravo', { discontinued_at: '2026-05-02T03:00:00Z' }),
        named('d', 'Delta', { discontinued_at: '2026-03-10T18:00:00Z' }),
      ])
    );
    renderPage();

    const names = within(inactiveRegion())
      .getAllByRole('button', { name: /^View details for / })
      .map((b) => b.textContent);
    expect(names).toEqual(['Charlie', 'Bravo', 'Delta', 'Alpha']);
  });

  it('a DISCONTINUED med keeps its "Inactive" badge and its Reactivate action', async () => {
    const user = userEvent.setup();
    mockUseMedicationRoster.mockReturnValue(
      rosterResult([
        // Discontinued AND ended: discontinued wins — Reactivate does something.
        makeMed({
          id: 'disc-1',
          discontinued_at: '2026-01-02T15:00:00Z',
          recurrence_end_date: '2026-01-05',
        }),
      ])
    );
    renderPage();

    const inactive = inactiveRegion();
    expect(within(inactive).getByText('Inactive')).toBeInTheDocument();
    expect(within(inactive).queryByText(/^Ended/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'More actions for Metformin' }));
    expect(screen.getByRole('menuitem', { name: 'Reactivate' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
  });

  it('a two-series med with ONE series ended stays Active (8am ended, 8pm live)', async () => {
    const user = userEvent.setup();
    mockUseMedicationRoster.mockReturnValue(
      rosterResult([
        // The ended series' root is listed FIRST, so it is also the first
        // representative candidate — the live root must still win.
        makeMed({ id: 'am-ended', scheduled_time: '08:00:00', recurrence_end_date: day(-3) }),
        makeMed({ id: 'pm-live', scheduled_time: '20:00:00', refill_group_id: 'am-ended' }),
      ])
    );
    renderPage();

    // Only the live 8pm series has a row.
    const active = screen.queryByRole('region', { name: 'Evening' });
    expect(active).not.toBeNull();
    expect(within(active as HTMLElement).getByText('Metformin')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Inactive / Past medications' })).toBeNull();
    expect(screen.queryByText(/^Ended/)).toBeNull();
    // Discontinue targets the LIVE root (representativeScore treats ended as inactive).
    await chooseAction(user, 'Metformin', 'Discontinue');
    expect(screen.getByRole('dialog', { name: 'discontinue-med-dialog' })).toHaveTextContent(
      'status-pm-live-'
    );
  });

  it('lists a root-only med that ended 40 days ago (outside the window) under Inactive', () => {
    // The shape `includeInactiveRoots=true` adds: the series ROOT alone, no
    // window rows, discontinued_at null.
    const end = day(-40);
    mockUseMedicationRoster.mockReturnValue(
      rosterResult([
        makeMed({
          id: 'old-root',
          title: 'Prednisone',
          medication_name: 'Prednisone',
          medication_dosage: '5 mg',
          scheduled_date: day(-70),
          recurrence_end_date: end,
        }),
      ])
    );
    renderPage();

    const expected = new Date(end + 'T12:00:00Z').toLocaleDateString('en', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });
    expect(within(inactiveRegion()).getByText('Prednisone')).toBeInTheDocument();
    expect(within(inactiveRegion()).getByText(`Ended ${expected}`)).toBeInTheDocument();
  });

  it('a MATERIALIZED child of an ended series joins it under Inactive (end date lives on the root)', () => {
    // "This & future" writes recurrence_end_date on the ROOT only; a child that
    // was materialized earlier (confirmed dose) carries no rule and no end date.
    mockUseMedicationRoster.mockReturnValue(
      rosterResult([
        makeMed({ id: 'root-e', scheduled_date: day(-30), recurrence_end_date: day(-12) }),
        makeMed({
          id: 'child-e',
          parent_event_id: 'root-e',
          recurrence_rule: null,
          recurrence_end_date: null,
          scheduled_date: day(-13),
        } as Partial<CalendarEvent>),
      ])
    );
    renderPage();

    expect(activeRegion()).toBeNull();
    expect(within(inactiveRegion()).getByText('Metformin')).toBeInTheDocument();
  });

  it('a med whose series ALL ended shows the LATEST end date', () => {
    mockUseMedicationRoster.mockReturnValue(
      rosterResult([
        makeMed({ id: 'am-e', scheduled_time: '08:00:00', recurrence_end_date: '2026-01-05' }),
        makeMed({
          id: 'pm-e',
          scheduled_time: '20:00:00',
          recurrence_end_date: '2026-02-10',
          refill_group_id: 'am-e',
        }),
      ])
    );
    renderPage();

    expect(within(inactiveRegion()).getByText('Ended Feb 10, 2026')).toBeInTheDocument();
  });

  // The `includeInactiveRoots` payload when the window holds ONLY confirmed
  // physical children of a stopped series: the root (dated outside the window)
  // carries the stamp, the children carry none. Status is PER SERIES.
  const stoppedSeriesPayload = (rootStamp: Partial<CalendarEvent>) => [
    makeMed({
      id: 'root-90',
      scheduled_date: day(-90),
      quantity_remaining: 3,
      pills_per_day: 1,
      ...rootStamp,
    }),
    ...[-14, -13, -12, -11, -10].map((n) =>
      makeMed({
        id: `child${n}`,
        parent_event_id: 'root-90',
        recurrence_rule: null,
        recurrence_end_date: null,
        discontinued_at: null,
        scheduled_date: day(n),
        confirmation: { status: 'taken' },
      } as unknown as Partial<CalendarEvent>)
    ),
  ];

  it('root + confirmed children of an ENDED series: one Inactive card, Ended, no status action, no stock', async () => {
    const user = userEvent.setup();
    const end = day(-10);
    mockUseMedicationRoster.mockReturnValue(
      rosterResult(stoppedSeriesPayload({ recurrence_end_date: end }))
    );
    renderPage();

    expect(activeRegion()).toBeNull();
    const cards = within(inactiveRegion()).getAllByRole('listitem');
    expect(cards).toHaveLength(1);
    const expected = new Date(end + 'T12:00:00Z').toLocaleDateString('en', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });
    expect(within(cards[0]).getByText(`Ended ${expected}`)).toBeInTheDocument();
    expect(screen.queryByText(/days? left/)).toBeNull();

    await user.click(screen.getByRole('button', { name: 'More actions for Metformin' }));
    expect(screen.queryByRole('menuitem', { name: 'Reactivate' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Discontinue' })).toBeNull();
    await user.keyboard('{Escape}');

    // The detail sheet shows no refill figure for it either.
    await user.click(screen.getByRole('button', { name: /^View details for Metformin/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText(/days? left/)).toBeNull();
  });

  it('root + confirmed children of a DISCONTINUED series: one Inactive card, "Inactive", Reactivate', async () => {
    const user = userEvent.setup();
    mockUseMedicationRoster.mockReturnValue(
      rosterResult(stoppedSeriesPayload({ discontinued_at: `${day(-10)}T18:00:00Z` }))
    );
    renderPage();

    expect(activeRegion()).toBeNull();
    const cards = within(inactiveRegion()).getAllByRole('listitem');
    expect(cards).toHaveLength(1);
    expect(within(cards[0]).getByText('Inactive')).toBeInTheDocument();
    expect(within(cards[0]).queryByText(/^Ended/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'More actions for Metformin' }));
    expect(screen.getByRole('menuitem', { name: 'Reactivate' })).toBeInTheDocument();
  });

  it('a series whose end date is TODAY or later is still Active', () => {
    mockUseMedicationRoster.mockReturnValue(
      rosterResult([makeMed({ id: 'ends-soon', recurrence_end_date: day(5) })])
    );
    renderPage();

    expect(within(activeRegion() as HTMLElement).getByText('Metformin')).toBeInTheDocument();
  });

  it('ignores an ENDED series’ frozen counter when a live one shares the card', () => {
    mockUseMedicationRoster.mockReturnValue(
      rosterResult([
        makeMed({
          id: 'am-ended',
          recurrence_end_date: day(-3),
          quantity_remaining: 4,
          pills_per_day: 1,
        }),
        makeMed({
          id: 'pm-live',
          scheduled_time: '20:00:00',
          refill_group_id: 'am-ended',
          quantity_remaining: 90,
          pills_per_day: 1,
        }),
      ])
    );
    renderPage();

    expect(screen.queryByText(/Low stock/)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// AS-NEEDED (PRN) medications on the roster. No limits, no counters: the card
// says "Last given {time} by {name}" or "Not given yet". Gave a dose / History
// are editor-only. The give flow itself is tested in AsNeededSection.test.tsx.
// ---------------------------------------------------------------------------
describe('MedicationsPage — as-needed medications', () => {
  const prn = makeMed({
    id: 'prn-1',
    title: 'Ibuprofen',
    medication_name: 'Ibuprofen',
    medication_dosage: '200 mg',
    scheduled_time: null,
    recurrence_rule: null,
    as_needed: true,
    as_needed_reason: 'pain',
  });
  const lastDose = {
    id: 'd1',
    given_at: '2026-06-12T13:15:00Z',
    given_by: { id: 'jennie', first_name: 'Jennie', last_name: null },
    note: null,
  };

  it('lists active as-needed medications in their OWN "As needed" section, not among the dose-time cards', () => {
    mockUseMedicationRoster.mockReturnValue(rosterResult([activeMed, prn]));
    renderPage();
    const asNeeded = screen.getByRole('region', { name: 'When needed' });
    expect(within(asNeeded).getByText('Ibuprofen')).toBeInTheDocument();
    const active = screen.getByRole('region', { name: 'Morning' });
    expect(within(active).queryByText('Ibuprofen')).toBeNull();
    // No schedule line, no time.
    expect(within(asNeeded).queryByText(/No scheduled time/)).toBeNull();
    expect(within(asNeeded).getByText('for pain')).toBeInTheDocument();
  });

  it('a circle with ONLY an as-needed medication is not the empty state', () => {
    mockUseMedicationRoster.mockReturnValue(rosterResult([prn]));
    renderPage();
    expect(screen.queryByText('No medications yet')).toBeNull();
    expect(screen.getByRole('region', { name: 'When needed' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Morning' })).toBeNull();
  });

  it('"1 tablet daily" and "extra as needed" of the same name and dose are TWO cards (D5)', () => {
    const scheduled = makeMed({ id: 'sched', title: 'Ibuprofen', medication_name: 'Ibuprofen', medication_dosage: '200 mg' });
    mockUseMedicationRoster.mockReturnValue(rosterResult([scheduled, prn]));
    renderPage();
    expect(screen.getAllByText('Ibuprofen')).toHaveLength(2);
  });

  it('shows "Not given yet" until a dose exists, then "Last given … by …"', () => {
    mockUseMedicationRoster.mockReturnValue(rosterResult([prn]));
    renderPage();
    expect(screen.getByTestId('as-needed-last-given')).toHaveTextContent('Not given yet');
  });

  it('with a summary: "Last given 9:15 AM (New York) by Jennie"; no counter text anywhere on the card', () => {
    mockSummaries.mockReturnValue({ summaries: { 'prn-1': { last_dose: lastDose } }, isSuccess: true });
    mockUseMedicationRoster.mockReturnValue(rosterResult([prn]));
    renderPage();
    const card = screen.getByText('Ibuprofen').closest('li') as HTMLElement;
    expect(within(card).getByTestId('as-needed-last-given').textContent).toMatch(
      /^Last given .*by Jennie$/
    );
    expect(card.textContent).not.toMatch(/\d+ of \d+|in 24 ?h|OK again|limit/i);
  });

  it('"Gave a dose" starts the shared flow for THAT medication', async () => {
    mockUseMedicationRoster.mockReturnValue(rosterResult([prn]));
    renderPage();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Gave a dose of Ibuprofen' }));
    expect(mockRequestGive).toHaveBeenCalledWith({ id: 'prn-1', name: 'Ibuprofen', dosage: '200 mg' });
  });

  it('FALSIFIER — a view-only member sees the card and History, never "Gave a dose"', () => {
    mockUseCircle.mockReturnValue({ canEdit: false, timezone: 'America/New_York' });
    mockUseMedicationRoster.mockReturnValue(rosterResult([prn]));
    renderPage();
    expect(screen.queryByRole('button', { name: /Gave a dose/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'History for Ibuprofen' })).toBeInTheDocument();
  });

  it('History opens the dose log for that medication', async () => {
    mockUseMedicationRoster.mockReturnValue(rosterResult([prn]));
    renderPage();
    await userEvent.setup().click(screen.getByRole('button', { name: 'History for Ibuprofen' }));
    expect(screen.getByRole('dialog', { name: 'dose-history-modal' })).toHaveTextContent('history-Ibuprofen');
  });

  it('an INACTIVE as-needed medication keeps History but offers no "Gave a dose"', () => {
    mockUseMedicationRoster.mockReturnValue(
      rosterResult([{ ...prn, discontinued_at: '2026-07-01T12:00:00Z' } as CalendarEvent])
    );
    renderPage();
    const inactive = screen.getByRole('region', { name: 'Inactive / Past medications' });
    expect(within(inactive).getByText('Ibuprofen')).toBeInTheDocument();
    expect(within(inactive).queryByRole('button', { name: /Gave a dose/ })).toBeNull();
    expect(within(inactive).getByRole('button', { name: 'History for Ibuprofen' })).toBeInTheDocument();
  });

  it('the detail sheet says "Medication · As needed", drops Time and Repeat, offers Dose history and Gave a dose', async () => {
    mockUseMedicationRoster.mockReturnValue(rosterResult([prn]));
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'View details for Ibuprofen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ibuprofen' });
    expect(within(dialog).getByText('Medication · As needed')).toBeInTheDocument();
    expect(within(dialog).queryByText('Time')).toBeNull();
    expect(within(dialog).queryByText('Repeat')).toBeNull();
    expect(within(dialog).getByText('None · as needed')).toBeInTheDocument();
    expect(within(dialog).getByText('pain')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Gave a dose' }));
    // The detail sheet's flow reports surface 'detail' (the roster card says 'meds_tab').
    expect(mockRequestGive).toHaveBeenCalledWith({
      id: 'prn-1',
      name: 'Ibuprofen',
      dosage: '200 mg',
      surface: 'detail',
    });
  });
});

// ── Simple UI 1.3.1: header, zone line, time-of-day groups, weekly summary ────
describe('MedicationsPage — simple UI', () => {
  const rosa = { canEdit: true, timezone: 'America/New_York', circle: { recipient_name: 'Rosa' } };
  const noWeek = { data: undefined, isError: false };

  afterEach(() => {
    mockUseWeeklyAdherence.mockReturnValue(noWeek);
    document.documentElement.style.fontSize = '';
  });

  it('header is "{{name}}\'s meds", and "My meds" on a self-care circle', () => {
    mockUseCircle.mockReturnValue(rosa);
    const { unmount } = renderPage();
    expect(screen.getByRole('heading', { level: 1, name: "Rosa's meds" })).toBeInTheDocument();
    unmount();

    mockUseCircle.mockReturnValue({ ...rosa, circle: { recipient_name: 'Sam', is_self_care: true } });
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'My meds' })).toBeInTheDocument();
  });

  it('falls back to "Medications" until the recipient name is known', () => {
    mockUseCircle.mockReturnValue({ canEdit: true, timezone: 'America/New_York' });
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Medications' })).toBeInTheDocument();
  });

  it('shows ONE zone line only when the viewer’s clock differs (Denver viewer, New York recipient)', () => {
    mockUseCircle.mockReturnValue(rosa);
    renderPage();
    expect(screen.getByText("Times are Rosa's time · 2 hours ahead of you")).toBeInTheDocument();
  });

  it('says "behind you" for an earlier recipient clock and singularises one hour', () => {
    mockUseCircle.mockReturnValue({ ...rosa, timezone: 'America/Los_Angeles' });
    renderPage();
    expect(screen.getByText("Times are Rosa's time · 1 hour behind you")).toBeInTheDocument();
  });

  it('shows NO zone line when the viewer shares the recipient’s zone', () => {
    mockUseCircle.mockReturnValue({ ...rosa, timezone: 'America/Denver' });
    renderPage();
    expect(screen.queryByText(/Times are/)).toBeNull();
  });

  describe('one-line summary on both tabs (no layout jump between Medications | History)', () => {
    const med = (id: string, name: string, over: Partial<CalendarEvent> = {}) =>
      makeMed({ id, medication_name: name, title: name, ...over });
    const prn = (id: string, name: string) =>
      med(id, name, { as_needed: true, recurrence_rule: null, scheduled_time: null });
    const denver = { ...rosa, timezone: 'America/Denver' };
    const subtitle = () => screen.getAllByTestId('page-subtitle');

    it('none: "No medications yet."', () => {
      mockUseCircle.mockReturnValue(denver);
      mockUseMedicationRoster.mockReturnValue(rosterResult([]));
      renderPage();
      expect(subtitle()).toHaveLength(1);
      expect(subtitle()[0]).toHaveTextContent(/^No medications yet\.$/);
    });

    it('scheduled only, singular and plural', () => {
      mockUseCircle.mockReturnValue(denver);
      mockUseMedicationRoster.mockReturnValue(rosterResult([med('a', 'Metformin')]));
      const { unmount } = renderPage();
      expect(subtitle()[0]).toHaveTextContent(/^1 medication$/);
      unmount();
      mockUseMedicationRoster.mockReturnValue(
        rosterResult([med('a', 'Metformin'), med('b', 'Aspirin')])
      );
      renderPage();
      expect(subtitle()[0]).toHaveTextContent(/^2 medications$/);
    });

    it('mixed: "{scheduled} scheduled · {asNeeded} as needed"', () => {
      mockUseCircle.mockReturnValue(denver);
      mockUseMedicationRoster.mockReturnValue(
        rosterResult([med('a', 'Metformin'), med('b', 'Aspirin'), prn('c', 'Ibuprofen')])
      );
      renderPage();
      expect(subtitle()[0]).toHaveTextContent(/^2 scheduled \u00b7 1 as needed$/);
    });

    it('as-needed only: "{asNeeded} as needed"', () => {
      mockUseCircle.mockReturnValue(denver);
      mockUseMedicationRoster.mockReturnValue(
        rosterResult([prn('c', 'Ibuprofen'), prn('d', 'Tylenol')])
      );
      renderPage();
      expect(subtitle()[0]).toHaveTextContent(/^2 as needed$/);
    });

    it('ended and discontinued medications are not counted', () => {
      mockUseCircle.mockReturnValue(denver);
      mockUseMedicationRoster.mockReturnValue(
        rosterResult([
          med('a', 'Metformin'),
          med('b', 'Warfarin', { discontinued_at: '2026-07-20T12:00:00Z' }),
          med('c', 'Amoxicillin', { scheduled_date: '2026-07-01', recurrence_end_date: '2026-08-19' }),
        ])
      );
      renderPage();
      expect(subtitle()[0]).toHaveTextContent(/^1 medication$/);
    });

    it('zone differs: the SAME single line gets a short zone suffix; the full sentence is for screen readers', () => {
      mockUseCircle.mockReturnValue(rosa);
      mockUseMedicationRoster.mockReturnValue(rosterResult([med('a', 'Metformin')]));
      renderPage();
      expect(subtitle()).toHaveLength(1);
      expect(subtitle()[0]).toHaveTextContent(/^1 medication \u00b7 New York$/);
      expect(screen.getByTestId('meds-zone-sr')).toHaveTextContent(
        "Times are Rosa's time · 2 hours ahead of you"
      );
      expect(screen.getByTestId('meds-zone-sr')).toHaveClass('sr-only');
    });

    it('holds the line (a non-breaking space) while the roster loads, so nothing moves when it lands', () => {
      mockUseCircle.mockReturnValue(denver);
      mockUseMedicationRoster.mockReturnValue(rosterResult([], { isLoading: true }));
      renderPage();
      expect(subtitle()).toHaveLength(1);
      expect(subtitle()[0].textContent).toBe('\u00a0');
    });

    it('BOTH tabs render exactly one subtitle, in the same element and style', async () => {
      const user = userEvent.setup();
      mockUseCircle.mockReturnValue(denver);
      mockUseMedicationRoster.mockReturnValue(rosterResult([med('a', 'Metformin')]));
      renderPage();
      const onMeds = subtitle();
      expect(onMeds).toHaveLength(1);
      const cls = onMeds[0].className;
      await user.click(screen.getByRole('tab', { name: 'History' }));
      const onHistory = subtitle();
      expect(onHistory).toHaveLength(1);
      expect(onHistory[0]).toHaveTextContent('Track adherence and review what was taken when.');
      expect(onHistory[0].className).toBe(cls);
    });
  });

  it('groups by the dose’s own time: Morning, Midday, Evening, Bedtime, then When needed', () => {
    mockUseCircle.mockReturnValue(rosa);
    mockUseMedicationRoster.mockReturnValue(
      rosterResult([
        makeMed({ id: 'a', medication_name: 'Aspirin', title: 'Aspirin', scheduled_time: '21:00:00' }),
        makeMed({ id: 'b', medication_name: 'Baclofen', title: 'Baclofen', scheduled_time: '07:30:00' }),
        makeMed({ id: 'c', medication_name: 'Citalopram', title: 'Citalopram', scheduled_time: '12:00:00' }),
        makeMed({ id: 'd', medication_name: 'Digoxin', title: 'Digoxin', scheduled_time: '18:00:00' }),
        makeMed({
          id: 'e',
          medication_name: 'Ibuprofen',
          title: 'Ibuprofen',
          as_needed: true,
          recurrence_rule: null,
          scheduled_time: null,
        }),
      ])
    );
    renderPage();
    const headings = screen
      .getAllByRole('heading', { level: 2 })
      .map((h) => h.textContent)
      .filter((text) => ['Morning', 'Midday', 'Evening', 'Bedtime', 'When needed'].includes(text ?? ''));
    expect(headings).toEqual(['Morning', 'Midday', 'Evening', 'Bedtime', 'When needed']);
    expect(within(screen.getByRole('region', { name: 'Bedtime' })).getByText('Aspirin')).toBeVisible();
    expect(within(screen.getByRole('region', { name: 'Morning' })).getByText('7:30 AM')).toBeVisible();
    expect(within(screen.getByRole('region', { name: 'When needed' })).getByText('Ibuprofen')).toBeVisible();
  });

  it('uses the ONE boundary rule shared with mobile: 05:00-10:59 / 11:00-15:59 / 16:00-20:59 / 21:00-04:59', () => {
    mockUseCircle.mockReturnValue(rosa);
    const at = (id: string, time: string) =>
      makeMed({ id, medication_name: `Med${id}`, title: `Med${id}`, scheduled_time: time });
    mockUseMedicationRoster.mockReturnValue(
      rosterResult([
        at('1', '04:59:00'),
        at('2', '05:00:00'),
        at('3', '10:59:00'),
        at('4', '11:00:00'),
        at('5', '15:59:00'),
        at('6', '16:00:00'),
        at('7', '20:59:00'),
        at('8', '21:00:00'),
      ])
    );
    renderPage();
    const names = (part: string) =>
      within(screen.getByRole('region', { name: part }))
        .getAllByTestId('med-time-row')
        .map((r) => r.textContent ?? '');
    const has = (rows: string[], name: string) => rows.some((r) => r.includes(name));
    const morning = names('Morning');
    const midday = names('Midday');
    const evening = names('Evening');
    const bedtime = names('Bedtime');
    expect([has(morning, 'Med2'), has(morning, 'Med3'), has(morning, 'Med1')]).toEqual([true, true, false]);
    expect([has(midday, 'Med4'), has(midday, 'Med5')]).toEqual([true, true]);
    expect([has(evening, 'Med6'), has(evening, 'Med7'), has(evening, 'Med8')]).toEqual([true, true, false]);
    // 04:59 and 21:00 are BEDTIME (it wraps midnight); the after-midnight dose sorts last.
    expect(bedtime.findIndex((r) => r.includes('Med8'))).toBeLessThan(
      bedtime.findIndex((r) => r.includes('Med1'))
    );
  });

  it('a scheduled med with no usable time is listed under ANYTIME, between Bedtime and When needed', () => {
    mockUseCircle.mockReturnValue(rosa);
    mockUseMedicationRoster.mockReturnValue(
      rosterResult([
        makeMed({ id: 'a', medication_name: 'Timed', title: 'Timed', scheduled_time: '07:30:00' }),
        makeMed({ id: 'u', medication_name: 'Untimed', title: 'Untimed', scheduled_time: null }),
        makeMed({
          id: 'p',
          medication_name: 'Ibuprofen',
          title: 'Ibuprofen',
          as_needed: true,
          recurrence_rule: null,
          scheduled_time: null,
        }),
      ])
    );
    renderPage();
    const headings = screen
      .getAllByRole('heading', { level: 2 })
      .map((h) => h.textContent)
      .filter((text) => ['Morning', 'Anytime', 'When needed'].includes(text ?? ''));
    expect(headings).toEqual(['Morning', 'Anytime', 'When needed']);
    expect(within(screen.getByRole('region', { name: 'Anytime' })).getByText('Untimed')).toBeVisible();
  });

  it('rows within a group are in time order, one time per row, no zone suffix', () => {
    mockUseCircle.mockReturnValue(rosa);
    mockUseMedicationRoster.mockReturnValue(
      rosterResult([
        makeMed({ id: 'l', medication_name: 'Lisinopril', title: 'Lisinopril', scheduled_time: '08:00:00' }),
        makeMed({ id: 'o', medication_name: 'Losartan', title: 'Losartan', scheduled_time: '07:30:00' }),
      ])
    );
    renderPage();
    const rows = within(screen.getByRole('region', { name: 'Morning' })).getAllByTestId('med-time-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('7:30 AM');
    expect(rows[0]).toHaveTextContent('Losartan');
    expect(rows[1]).toHaveTextContent('8:00 AM');
    expect(rows[1]).not.toHaveTextContent(/New York|ET\b/);
  });

  it('large text stacks the rows and reports large_text_layout once', async () => {
    const { Analytics } = await import('@/lib/analytics');
    const { resetLargeTextReports } = await import('@/lib/largeText');
    resetLargeTextReports();
    const spy = vi.spyOn(Analytics, 'largeTextLayout').mockImplementation(() => {});
    document.documentElement.style.fontSize = '32px';
    mockUseCircle.mockReturnValue(rosa);
    renderPage();
    expect(spy).toHaveBeenCalledWith('meds', true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTestId('med-time-row')[0].className).toContain('flex-col');
    spy.mockRestore();
  });

  describe('weekly adherence summary (moved from the Overview)', () => {
    it('P: reads "This week 86% taken · Report ›" and is ONE link to the report page with the meds_history preset', async () => {
      mockUseCircle.mockReturnValue(rosa);
      mockUseWeeklyAdherence.mockReturnValue({
        data: { scheduled: 14, adherence_rate: 85.7, daily_breakdown: [] },
        isError: false,
      });
      renderPage();
      const line = screen.getByTestId('week-adherence');
      expect(line).toHaveTextContent('This week 86% taken');
      expect(line).toHaveTextContent('Report ›');
      expect(line.tagName).toBe('A');
      expect(line.getAttribute('href')).toMatch(/\/circles\/[^/]+\/report\?from=meds_history$/);
      // The screen-reader name says where it goes: the report for the doctor, not "adherence report".
      expect(screen.getByRole('link', { name: 'This week 86% taken. Open the report for the doctor' })).toBe(line);
    });

    it('N: it does not switch to the History tab and has no adherence-report wording', async () => {
      mockUseCircle.mockReturnValue(rosa);
      mockUseWeeklyAdherence.mockReturnValue({
        data: { scheduled: 14, adherence_rate: 85.7, daily_breakdown: [] },
        isError: false,
      });
      renderPage();
      expect(screen.getByRole('tab', { name: 'Medications' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('week-adherence').getAttribute('aria-label')).not.toMatch(/adherence report/i);
      expect(screen.queryByRole('button', { name: /Report/ })).toBeNull();
    });

    it('is hidden with nothing scheduled, on error, and while loading', () => {
      mockUseCircle.mockReturnValue(rosa);
      for (const value of [
        { data: { scheduled: 0, adherence_rate: 0, daily_breakdown: [] }, isError: false },
        { data: undefined, isError: true },
        { data: undefined, isError: false },
      ]) {
        mockUseWeeklyAdherence.mockReturnValue(value);
        const { unmount } = renderPage();
        expect(screen.queryByTestId('week-adherence')).toBeNull();
        unmount();
      }
    });
  });
});

// OWNER REPORT 1.4.0 (7), 2026-11-01: "Zyrtec 10mg" daily at 7:00 AM, today's dose
// TAKEN, then edited to 7:15 AM; the roster card kept the old 7:00. The shapes are
// what local GET /events returned for that sequence: no root in the pool (the
// anchor occurrence is frozen into a child), materialized children keep the time
// they had when logged, virtual rows carry the new time. Web also folded every
// PAST child's time in, so "7:00 AM · 7:15 AM" showed even with nothing taken.
describe('MedicationsPage — roster after a time edit shows the SERIES time', () => {
  const TZ = 'America/New_York';
  const today = () => getDateInTimezone(TZ);
  const zyrtec = { medication_name: 'Zyrtec', title: 'Zyrtec', medication_dosage: '10mg' };
  const child = (id: string, root: string, date: string, time: string) =>
    makeMed({ ...zyrtec, id, parent_event_id: root, scheduled_date: date, scheduled_time: time, recurrence_rule: null, is_virtual: false });
  const virtual = (root: string, date: string, time: string) =>
    makeMed({ ...zyrtec, id: `${root}_${date}`, parent_event_id: root, scheduled_date: date, scheduled_time: time, recurrence_rule: 'daily', is_virtual: true });
  const editedSeries = (root: string, oldTime: string, newTime: string, takenToday = true) => [
    child(`${root}-anchor`, root, addDaysToIsoDay(today(), -3), oldTime),
    virtual(root, addDaysToIsoDay(today(), -2), newTime),
    virtual(root, addDaysToIsoDay(today(), -1), newTime),
    takenToday ? child(`${root}-today`, root, today(), oldTime) : virtual(root, today(), newTime),
    virtual(root, addDaysToIsoDay(today(), 1), newTime),
    virtual(root, addDaysToIsoDay(today(), 2), newTime),
  ];

  beforeEach(() => {
    mockUseCircle.mockReturnValue({ canEdit: true, timezone: TZ });
  });

  it('the card and its detail sheet read the new time (7:15), never the logged 7:00', async () => {
    const user = userEvent.setup();
    mockUseMedicationRoster.mockReturnValue(rosterResult(editedSeries('z1', '07:00:00', '07:15:00')));
    renderPage();
    const morning = screen.getByRole('region', { name: 'Morning' });
    const rows = within(morning).getAllByTestId('med-time-row');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('7:15 AM');
    expect(rows[0]).not.toHaveTextContent('7:00 AM');
    await user.click(within(morning).getByRole('button', { name: 'View details for Zyrtec' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('7:15 AM');
    expect(dialog).not.toHaveTextContent('7:00 AM');
  });

  it('nothing taken today: a past frozen child does not add its old time either', () => {
    mockUseMedicationRoster.mockReturnValue(
      rosterResult(editedSeries('z1', '07:00:00', '07:15:00', false))
    );
    renderPage();
    expect(screen.getByRole('region', { name: 'Morning' })).not.toHaveTextContent('7:00 AM');
  });

  it('the group follows the new time: 10:45 AM -> 4:30 PM moves the med to Evening', () => {
    mockUseMedicationRoster.mockReturnValue(rosterResult(editedSeries('z1', '10:45:00', '16:30:00')));
    renderPage();
    expect(within(screen.getByRole('region', { name: 'Evening' })).getByText('Zyrtec')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Morning' })).toBeNull();
  });

  it('multi-time med: editing the 8 AM series to 8:15 keeps the 8 PM series', () => {
    mockUseMedicationRoster.mockReturnValue(
      rosterResult([
        ...editedSeries('am', '08:00:00', '08:15:00'),
        child('pm-today', 'pm', today(), '20:00:00'),
        virtual('pm', addDaysToIsoDay(today(), 1), '20:00:00'),
      ])
    );
    renderPage();
    const morning = screen.getByRole('region', { name: 'Morning' });
    expect(morning).toHaveTextContent('8:15 AM');
    expect(morning).not.toHaveTextContent('8:00 AM');
    expect(screen.getByRole('region', { name: 'Evening' })).toHaveTextContent('8:00 PM');
  });
});

// ONE ADD PATTERN (owner 2026-11-08, mobile parity): the header action ("Add medication",
// entry 'header') on Medications AND History; an OUTLINE "Add medication" at the BOTTOM of the
// roster when it has medications (entry 'list_button'); History lists doses, so no in-page add.
describe('MedicationsPage — one add pattern', () => {
  it('the header action is named and tagged header, on both tabs', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getAllByRole('button', { name: 'Add medication' })[0]);
    expect(screen.getByRole('dialog', { name: 'add-event-modal' })).toHaveAttribute('data-entry', 'header');
  });

  it('History keeps the header action and has no in-page add', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(pageTab('History'));
    expect(screen.getAllByRole('button', { name: 'Add medication' }).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('meds-add-medication-bottom')).not.toBeInTheDocument();
  });

  it('roster with medications: an outline "Add medication" after the last card, tagged list_button', async () => {
    const user = userEvent.setup();
    renderPage();
    const bottom = screen.getByTestId('meds-add-medication-bottom');
    expect(bottom).toHaveAccessibleName('Add medication');
    expect(bottom.className).toContain('border-primary-outline');
    const last = screen.getByText('Lisinopril');
    expect(last.compareDocumentPosition(bottom) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(bottom);
    expect(screen.getByRole('dialog', { name: 'add-event-modal' })).toHaveAttribute('data-entry', 'list_button');
  });

  it('empty roster: no bottom button (the empty state is the action)', () => {
    mockUseMedicationRoster.mockReturnValue(rosterResult([]));
    renderPage();
    expect(screen.queryByTestId('meds-add-medication-bottom')).not.toBeInTheDocument();
  });

  it('a view-only member: none', () => {
    mockUseCircle.mockReturnValue({ canEdit: false, timezone: 'America/New_York' });
    renderPage();
    expect(screen.queryByTestId('meds-add-medication-bottom')).not.toBeInTheDocument();
  });
});

// Quiet-circle back-off (1.4.2): "Follow-up alerts are paused" as a slim line at the top of Meds.
describe('MedicationsPage dose-alerts line', () => {
  const paused = {
    state: { paused: true, paused_since: '2026-12-01T17:00:00.000Z', answer: null, can_answer: true },
    settled: true,
    isError: false,
    refetch: vi.fn(),
  };
  afterEach(async () => {
    const { useDoseAlerts } = await import('@/hooks/useDoseAlerts');
    vi.mocked(useDoseAlerts).mockReturnValue({
      state: { paused: false, paused_since: null, answer: null, can_answer: false },
      settled: true,
      isError: false,
      refetch: vi.fn(),
    });
  });

  it('N paused:false shows no line', async () => {
    renderPage();
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByTestId('dose-alerts-notice-meds')).toBeNull();
    expect(screen.queryByText(/Follow-up alerts are paused/)).toBeNull();
  });

  it('P paused: the slim banner with the dose-time line, "Turn on" and Not now', async () => {
    const { useDoseAlerts } = await import('@/hooks/useDoseAlerts');
    vi.mocked(useDoseAlerts).mockReturnValue(paused as never);
    renderPage();
    const line = await screen.findByTestId('dose-alerts-notice-meds');
    expect(within(line).getByText(/Reminders at dose time still come\./)).toBeInTheDocument();
    expect(within(line).getByRole('button', { name: 'Turn on' })).toBeInTheDocument();
    expect(within(line).getByRole('button', { name: 'Not now' })).toBeInTheDocument();
    expect(within(line).queryByRole('button', { name: 'Has the routine changed?' })).toBeNull();
  });

  it.each(['keep_paused', 'routine_changed'] as const)(
    'N an answered pause (%s) shows no banner on Meds',
    async (answer) => {
      const { useDoseAlerts } = await import('@/hooks/useDoseAlerts');
      vi.mocked(useDoseAlerts).mockReturnValue({
        ...paused,
        state: { ...paused.state, answer },
      } as never);
      renderPage();
      await screen.findByRole('heading', { level: 1 });
      expect(screen.queryByTestId('dose-alerts-notice-meds')).toBeNull();
    }
  );

  it('N view-only: the line shows without buttons', async () => {
    const { useDoseAlerts } = await import('@/hooks/useDoseAlerts');
    vi.mocked(useDoseAlerts).mockReturnValue({
      ...paused,
      state: { ...paused.state, can_answer: false },
    } as never);
    renderPage();
    const line = await screen.findByTestId('dose-alerts-notice-meds');
    expect(within(line).queryAllByRole('button')).toHaveLength(0);
  });
});
