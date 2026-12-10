import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '@/i18n';
import MedicationsPage from '../MedicationsPage';
import type { CalendarEvent } from '@/api/calendarEvents';
import { Analytics } from '@/lib/analytics';

// Pin the "device" timezone. A rendered time is labelled with the care
// recipient's zone only when the VIEWER is elsewhere, so without this the
// assertions below would depend on the machine running the suite (the dev
// machine is America/Denver; CI is not). Only getDeviceTimezone reads
// resolvedOptions — format/formatToParts are unaffected.
vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
  timeZone: 'America/Denver',
} as Intl.ResolvedDateTimeFormatOptions);


// ONE MEDICATION = THE DOSE TIMES ADDED TOGETHER IN ONE FORM (owner decision
// 2026-12-02). The Meds page end to end with the REAL Delete / Discontinue
// dialogs: what a row shows ("also ..."), what the confirmation names, and
// exactly what is sent. Medications added separately stay independent, even at
// the same name and dose.

const mockUseMedicationRoster = vi.fn();
const mockStatusMutateAsync = vi.fn();
const mockDeleteMutateAsync = vi.fn();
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
  useDeleteEvent: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
// Stop / restart / delete go out as the normal per-row requests (owner decision 2026-12-03).
vi.mock('@/api/calendarEvents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/calendarEvents')>();
  return {
    ...actual,
    setMedicationStatus: (...args: unknown[]) => mockStatusMutateAsync(...args),
    deleteEvent: (...args: unknown[]) => mockDeleteMutateAsync(...args),
  };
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

vi.mock('@/components/calendar/AddEventModal', () => ({
  AddEventModal: ({ event }: { event?: CalendarEvent | null }) => (
    <div role="dialog" aria-label="add-event-modal">
      {event ? `editing-${event.id}` : 'creating'}
    </div>
  ),
}));

const OWNER = '11111111-1111-4111-8111-111111111111';
const AFTERNOON = '22222222-2222-4222-8222-222222222222';
const EVENING = '33333333-3333-4333-8333-333333333333';
const NIGHT = '55555555-5555-4555-8555-555555555555';
const SEPARATE = '44444444-4444-4444-8444-444444444444';
const GROUP_IDS = [OWNER, AFTERNOON, EVENING];

function ibu(id: string, time: string, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id,
    circle_id: 'circle-1',
    event_type: 'medication',
    title: 'Ibuprofen',
    medication_name: 'Ibuprofen',
    medication_dosage: '800 mg',
    discontinued_at: null,
    scheduled_date: '2026-07-29',
    scheduled_time: time,
    recurrence_rule: 'daily',
    parent_event_id: null,
    created_at: '2026-06-01T00:00:00Z',
    updated_at: '2026-06-01T00:00:00Z',
    ...extra,
  } as CalendarEvent;
}
/** Current backend: `medication_group_id` on every row, no `refill_group_id` in the list. */
const linked = (): CalendarEvent[] => [
  ibu(OWNER, '08:00:00', { medication_group_id: OWNER }),
  ibu(AFTERNOON, '14:00:00', { medication_group_id: OWNER }),
  ibu(EVENING, '20:00:00', { medication_group_id: OWNER }),
];
/** The same medication from a backend that predates the field. */
const linkedOldBackend = (): CalendarEvent[] => [
  ibu(OWNER, '08:00:00'),
  ibu(AFTERNOON, '14:00:00', { refill_group_id: OWNER }),
  ibu(EVENING, '20:00:00', { refill_group_id: OWNER }),
];
const separate = (extra: Partial<CalendarEvent> = {}): CalendarEvent =>
  ibu(SEPARATE, '05:00:00', { medication_group_id: SEPARATE, ...extra });

function roster(events: CalendarEvent[]): void {
  mockUseMedicationRoster.mockReturnValue({
    events,
    data: events,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/circles/circle-1/meds']}>
      <Routes>
        <Route path="/circles/:circleId/meds" element={<MedicationsPage />} />
      </Routes>
    </MemoryRouter>
  );
}

/**
 * The page's dose rows, as "time | name | detail line", plus " | also ..." when
 * the row has its "also" LINE (its own element under the detail line).
 */
function rows(): string[] {
  return screen.getAllByTestId('med-time-row').map((row) => {
    const name = within(row).getByRole('button', { name: /^View details for/ });
    const also = within(row).queryByTestId('med-row-also');
    return [
      row.querySelector('span')?.textContent ?? '',
      name.textContent ?? '',
      (within(row).queryByTestId('med-row-detail')?.textContent ?? '').replace(/\u00A0/g, ' '),
      ...(also ? [(also.textContent ?? '').replace(/\u00A0/g, ' ')] : []),
    ].join(' | ');
  });
}
/** The row showing `time` in its time column. */
function rowAt(time: string): HTMLElement {
  const row = screen
    .getAllByTestId('med-time-row')
    .find((r) => r.querySelector('span')?.textContent === time);
  if (!row) throw new Error(`no row at ${time}`);
  return row;
}
async function chooseOn(
  user: ReturnType<typeof userEvent.setup>,
  time: string,
  action: string
): Promise<void> {
  await user.click(within(rowAt(time)).getByRole('button', { name: /^More actions for/ }));
  await user.click(screen.getByRole('menuitem', { name: action }));
}
const dialogText = (): string =>
  (screen.getByRole('dialog').textContent ?? '').replace(/ /g, ' ');

beforeEach(async () => {
  vi.clearAllMocks();
  if (i18n.language !== 'en') await i18n.changeLanguage('en');
  mockUseHourCycle.mockReturnValue('12h');
  mockSummaries.mockReturnValue({ summaries: {}, isSuccess: true });
  mockUseCircle.mockReturnValue({ canEdit: true, timezone: 'America/New_York' });
  mockStatusMutateAsync.mockResolvedValue({ discontinued: true, affected_count: 3, series_count: 3 });
  mockDeleteMutateAsync.mockResolvedValue({ historyKept: false, seriesCount: 3 });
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

const chips = (el: HTMLElement = screen.getByRole('dialog')): (string | null)[] =>
  within(el).getAllByRole('listitem').map((li) => li.textContent);

describe('Meds page: the "also" line of a linked medication', () => {
  it('POSITIVE a linked 3-time med shows "also ..." on each row: the OTHER times, in clock order', () => {
    // Server order deliberately not chronological.
    const [owner, afternoon, evening] = linked();
    roster([evening, owner, afternoon]);
    renderPage();
    expect(rows()).toEqual([
      '8:00 AM | Ibuprofen | 800 mg · Daily | also 2:00 PM, 8:00 PM',
      '2:00 PM | Ibuprofen | 800 mg · Daily | also 8:00 AM, 8:00 PM',
      '8:00 PM | Ibuprofen | 800 mg · Daily | also 8:00 AM, 2:00 PM',
    ]);
    // One medication in the summary line, not three.
    expect(screen.getByText(/^1 medication(\b|$)(?!s)/)).toBeInTheDocument();
  });

  it('POSITIVE each time is one unbreakable unit and the accessible name carries the other times', () => {
    roster(linked());
    renderPage();
    const also = within(rowAt('8:00 AM')).getByTestId('med-row-also');
    // Announced ONCE: the row button's name carries the times; the visible line is out of the a11y tree.
    expect(also).toHaveAttribute('aria-hidden', 'true');
    // NBSP inside "2:00 PM" (a wrap falls between times), a plain space after the comma.
    expect(also.textContent).toBe('also 2:00 PM, 8:00 PM');
    expect(
      within(rowAt('8:00 AM')).getByRole('button', {
        name: 'View details for Ibuprofen, also 2:00 PM, 8:00 PM',
      })
    ).toBeInTheDocument();
  });

  it('POSITIVE "also" is its OWN line: a separate element under "dose · frequency", never inline after a " · "', () => {
    roster(linked());
    renderPage();
    for (const time of ['8:00 AM', '2:00 PM', '8:00 PM']) {
      const row = rowAt(time);
      const detail = within(row).getByTestId('med-row-detail');
      const also = within(row).getByTestId('med-row-also');
      // Two sibling block lines, the detail first; neither contains the other.
      expect(detail.tagName).toBe('P');
      expect(also.tagName).toBe('P');
      expect(detail.contains(also)).toBe(false);
      expect(detail.nextElementSibling).toBe(also);
      expect(detail.textContent).toBe('800 mg · Daily');
      expect(detail.textContent).not.toContain('also');
      expect(also.textContent?.startsWith('also ')).toBe(true);
      // Same meta text style as the detail line: no new colour, no icon.
      expect(also.className).toContain('text-sm');
      expect(also.className).toContain('text-ink-2');
      expect(also.querySelector('svg, img')).toBeNull();
    }
  });

  it('NEGATIVE a medication with one time renders no "also" line at all', () => {
    roster([separate()]);
    renderPage();
    expect(within(rowAt('5:00 AM')).getByTestId('med-row-detail').textContent).toBe('800 mg · Daily');
    expect(screen.queryByTestId('med-row-also')).toBeNull();
  });

  it('POSITIVE a 4-time medication lists the other three on every row (24-hour viewer)', () => {
    mockUseHourCycle.mockReturnValue('24h');
    roster([...linked(), ibu(NIGHT, '22:30:00', { medication_group_id: OWNER })]);
    renderPage();
    expect(rows()).toEqual([
      '08:00 | Ibuprofen | 800 mg · Daily | also 14:00, 20:00, 22:30',
      '14:00 | Ibuprofen | 800 mg · Daily | also 08:00, 20:00, 22:30',
      '20:00 | Ibuprofen | 800 mg · Daily | also 08:00, 14:00, 22:30',
      '22:30 | Ibuprofen | 800 mg · Daily | also 08:00, 14:00, 20:00',
    ]);
  });

  it('POSITIVE Spanish: "también ..."', async () => {
    await i18n.changeLanguage('es');
    mockUseHourCycle.mockReturnValue('24h');
    roster(linked());
    renderPage();
    expect(screen.getAllByTestId('med-row-also')[0].textContent).toBe('también 14:00, 20:00');
  });

  it('POSITIVE old backend payload (no medication_group_id): linked rows still group via refill_group_id', () => {
    roster([...linkedOldBackend()].reverse());
    renderPage();
    expect(rows()).toEqual([
      '8:00 AM | Ibuprofen | 800 mg · Daily | also 2:00 PM, 8:00 PM',
      '2:00 PM | Ibuprofen | 800 mg · Daily | also 8:00 AM, 8:00 PM',
      '8:00 PM | Ibuprofen | 800 mg · Daily | also 8:00 AM, 2:00 PM',
    ]);
    expect(screen.getByText(/^1 medication(\b|$)(?!s)/)).toBeInTheDocument();
  });

  it('NEGATIVE two UNLINKED meds with identical name + dose are separate rows with NO "also" line', () => {
    roster([ibu(OWNER, '08:00:00', { medication_group_id: OWNER }), ibu(SEPARATE, '20:00:00', { medication_group_id: SEPARATE })]);
    renderPage();
    expect(rows()).toEqual(['8:00 AM | Ibuprofen | 800 mg · Daily', '8:00 PM | Ibuprofen | 800 mg · Daily']);
    expect(screen.queryByTestId('med-row-also')).toBeNull();
    expect(screen.getByText(/^2 medications/)).toBeInTheDocument();
  });

  it('NEGATIVE unlinked identical meds on an OLD backend (no ids to group by) are still separate', () => {
    roster([ibu(OWNER, '08:00:00'), ibu(SEPARATE, '20:00:00')]);
    renderPage();
    expect(rows()).toHaveLength(2);
    expect(screen.queryByTestId('med-row-also')).toBeNull();
  });

  it('NEGATIVE a linked med never names a separately added one, and the separate one names nothing', () => {
    roster([...linked(), separate()]);
    renderPage();
    expect(rows()).toEqual([
      '5:00 AM | Ibuprofen | 800 mg · Daily',
      '8:00 AM | Ibuprofen | 800 mg · Daily | also 2:00 PM, 8:00 PM',
      '2:00 PM | Ibuprofen | 800 mg · Daily | also 8:00 AM, 8:00 PM',
      '8:00 PM | Ibuprofen | 800 mg · Daily | also 8:00 AM, 2:00 PM',
    ]);
  });

  it('NEGATIVE a different dose is independent', () => {
    roster([
      ibu(OWNER, '08:00:00', { medication_group_id: OWNER }),
      ibu(SEPARATE, '20:00:00', { medication_dosage: '200 mg', medication_group_id: SEPARATE }),
    ]);
    renderPage();
    expect(rows()).toEqual(['8:00 AM | Ibuprofen | 800 mg · Daily', '8:00 PM | Ibuprofen | 200 mg · Daily']);
  });

  it('NEGATIVE a virtual instance and a child listed BEFORE their roots create no second entry', () => {
    const virtual = ibu(`${AFTERNOON}_2026-07-30`, '14:00:00', {
      parent_event_id: AFTERNOON,
      is_virtual: true,
      scheduled_date: '2026-07-30',
    });
    const child = ibu('child-evening', '20:00:00', {
      parent_event_id: EVENING,
      recurrence_rule: null,
      scheduled_date: '2026-07-28',
    });
    roster([virtual, child, ...linkedOldBackend()]);
    renderPage();
    expect(rows()).toEqual([
      '8:00 AM | Ibuprofen | 800 mg · Daily | also 2:00 PM, 8:00 PM',
      '2:00 PM | Ibuprofen | 800 mg · Daily | also 8:00 AM, 8:00 PM',
      '8:00 PM | Ibuprofen | 800 mg · Daily | also 8:00 AM, 2:00 PM',
    ]);
    expect(screen.getByText(/^1 medication(\b|$)(?!s)/)).toBeInTheDocument();
  });

  it('NEGATIVE a stopped linked time is not named on the rows that still run', () => {
    const [owner, afternoon, evening] = linked();
    roster([owner, { ...afternoon, discontinued_at: '2026-07-01T12:00:00Z' }, evening]);
    renderPage();
    expect(rows()).toEqual([
      '8:00 AM | Ibuprofen | 800 mg · Daily | also 8:00 PM',
      '8:00 PM | Ibuprofen | 800 mg · Daily | also 8:00 AM',
    ]);
  });
});

describe('Meds page: Delete follows the link', () => {
  it.each([
    ['owner listed first', (e: CalendarEvent[]) => e],
    ['owner listed last', (e: CalendarEvent[]) => [...e].reverse()],
  ])('POSITIVE (%s) Delete from ANY row asks, and "All 3 times" is ONE delete of the main row (no scope)', async (_l, order) => {
    for (const time of ['8:00 AM', '2:00 PM', '8:00 PM']) {
      mockDeleteMutateAsync.mockClear();
      const spy = vi.spyOn(Analytics, 'medicationDeleted');
      const user = userEvent.setup();
      roster(order(linked()));
      const view = renderPage();
      await chooseOn(user, time, 'Delete');
      expect(dialogText()).toContain('Delete all 3 times?');
      expect(dialogText()).toContain('This can apply to 3 times of Ibuprofen:');
      expect(chips()).toHaveLength(3);
      expect(chips().filter((c) => c?.endsWith('this one'))).toEqual([expect.stringContaining(time)]);
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'All 3 times' }));
      await waitFor(() => expect(mockDeleteMutateAsync).toHaveBeenCalledTimes(1));
      expect(mockDeleteMutateAsync.mock.calls[0]).toEqual(['circle-1', OWNER]);
      // The SERVER's count reaches analytics.
      await waitFor(() =>
        expect(spy).toHaveBeenCalledWith(
          'circle-1',
          expect.objectContaining({ surface: 'meds_tab', scope: 'medication', seriesCount: 3 })
        )
      );
      spy.mockRestore();
      view.unmount();
    }
  });

  it('POSITIVE Delete from the detail sheet asks the same question', async () => {
    const user = userEvent.setup();
    roster(linked());
    renderPage();
    await user.click(within(rowAt('2:00 PM')).getByRole('button', { name: /^View details for Ibuprofen/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(dialogText()).toContain('Delete all 3 times?'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(mockDeleteMutateAsync).toHaveBeenCalledTimes(1));
    expect(mockDeleteMutateAsync.mock.calls[0]).toEqual(['circle-1', OWNER]);
  });

  it('NEGATIVE Delete of a separately added same-name same-dose med sends ONLY its id and names ONLY its time', async () => {
    const user = userEvent.setup();
    mockDeleteMutateAsync.mockResolvedValue({ historyKept: false, seriesCount: 1 });
    roster([...linked(), separate()]);
    renderPage();
    await chooseOn(user, '5:00 AM', 'Delete');
    const text = dialogText();
    expect(text).toContain('Delete Ibuprofen 800 mg at 5:00 AM? It will be removed from your medication list');
    expect(text).not.toContain('8:00 AM');
    expect(text).not.toContain('All 3 times');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mockDeleteMutateAsync).toHaveBeenCalledTimes(1));
    expect(mockDeleteMutateAsync.mock.calls).toEqual([['circle-1', SEPARATE]]);
  });

  it('NEGATIVE Delete of the linked med beside a separate one never targets the separate id', async () => {
    const user = userEvent.setup();
    roster([separate(), ...linked()]);
    renderPage();
    await chooseOn(user, '8:00 PM', 'Delete');
    expect(dialogText()).not.toContain('5:00 AM');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(mockDeleteMutateAsync).toHaveBeenCalledTimes(1));
    expect(mockDeleteMutateAsync.mock.calls[0][1]).not.toBe(SEPARATE);
    expect(mockDeleteMutateAsync.mock.calls[0][1]).toBe(OWNER);
  });
});

describe('Meds page: Discontinue follows the link', () => {
  it('POSITIVE Discontinue from any row asks, and "All 3 times" sends one series-scoped request per time', async () => {
    const user = userEvent.setup();
    const spy = vi.spyOn(Analytics, 'medicationDiscontinued');
    roster([...linked(), separate()]);
    renderPage();
    await chooseOn(user, '2:00 PM', 'Discontinue');
    expect(dialogText()).toContain('Discontinue all 3 times?');
    expect(chips()).toEqual(['8:00 AM', '2:00 PM· this one', '8:00 PM']);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'All 3 times' }));
    await waitFor(() => expect(mockStatusMutateAsync).toHaveBeenCalledTimes(3));
    expect(mockStatusMutateAsync.mock.calls.map((c) => [c[1], c[2], c[3]]).sort()).toEqual(
      GROUP_IDS.map((id) => [id, true, 'series']).sort()
    );
    // The separately added one is never touched.
    expect(mockStatusMutateAsync.mock.calls.some((c) => c[1] === SEPARATE)).toBe(false);
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith('circle-1', expect.objectContaining({ seriesCount: 3 }))
    );
    spy.mockRestore();
  });

  it('NEGATIVE Discontinue of the separately added one sends ONLY its id and names ONLY its time', async () => {
    const user = userEvent.setup();
    mockStatusMutateAsync.mockResolvedValue({ discontinued: true, affected_count: 1, series_count: 1 });
    roster([...linked(), separate()]);
    renderPage();
    await chooseOn(user, '5:00 AM', 'Discontinue');
    const text = dialogText();
    expect(text).toContain('Discontinue Ibuprofen 800 mg at 5:00 AM?');
    expect(text).not.toContain('Stop ');
    expect(text).not.toContain('all 3 times');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discontinue' }));
    await waitFor(() => expect(mockStatusMutateAsync).toHaveBeenCalledTimes(1));
    expect(mockStatusMutateAsync.mock.calls).toEqual([['circle-1', SEPARATE, true, 'series']]);
  });
});

describe('Meds page: a stopped medication is ALWAYS listed (no name + dose rule)', () => {
  const STOPPED = '66666666-6666-4666-8666-666666666666';
  const stopped = (extra: Partial<CalendarEvent> = {}): CalendarEvent =>
    ibu(STOPPED, '09:00:00', {
      medication_group_id: STOPPED,
      discontinued_at: '2026-07-01T12:00:00Z',
      ...extra,
    });
  const inactiveRegion = () => screen.getByRole('region', { name: 'Inactive / Past medications' });

  it('POSITIVE two unlinked identical meds, one stopped and one active: TWO entries, one in each section', () => {
    roster([stopped(), separate()]);
    renderPage();
    // Active: the running one only.
    expect(rows()).toEqual(['5:00 AM | Ibuprofen | 800 mg · Daily']);
    // Inactive: the stopped twin is listed, with its own actions.
    expect(within(inactiveRegion()).getAllByText('Ibuprofen')).toHaveLength(1);
    expect(
      within(inactiveRegion()).getByRole('button', { name: 'More actions for Ibuprofen' })
    ).toBeInTheDocument();
  });

  it('POSITIVE the inactive twin is reactivatable: the request carries ONLY its id, the copy ONLY its time', async () => {
    const user = userEvent.setup();
    mockStatusMutateAsync.mockResolvedValue({ discontinued: false, affected_count: 1, series_count: 1 });
    roster([stopped(), separate()]);
    renderPage();
    await user.click(within(inactiveRegion()).getByRole('button', { name: 'More actions for Ibuprofen' }));
    await user.click(screen.getByRole('menuitem', { name: 'Reactivate' }));
    const text = dialogText();
    expect(text).toContain('Turn reminders back on for Ibuprofen 800 mg at 9:00 AM?');
    expect(text).not.toContain('5:00 AM');
    expect(text).not.toContain('applies to all');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reactivate' }));
    await waitFor(() => expect(mockStatusMutateAsync).toHaveBeenCalledTimes(1));
    // NEGATIVE half: never the active twin's id.
    expect(mockStatusMutateAsync.mock.calls).toEqual([['circle-1', STOPPED, false, 'series']]);
  });

  it('POSITIVE the inactive twin can be deleted on its own: ONLY its id, ONLY its time', async () => {
    const user = userEvent.setup();
    mockDeleteMutateAsync.mockResolvedValue({ historyKept: false, seriesCount: 1 });
    roster([stopped(), separate()]);
    renderPage();
    await user.click(within(inactiveRegion()).getByRole('button', { name: 'More actions for Ibuprofen' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(dialogText()).toContain('Delete Ibuprofen 800 mg at 9:00 AM?');
    expect(dialogText()).not.toContain('5:00 AM');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mockDeleteMutateAsync).toHaveBeenCalledTimes(1));
    expect(mockDeleteMutateAsync.mock.calls).toEqual([['circle-1', STOPPED]]);
  });

  it('NEGATIVE listed, not merged: the active one shows no "also" and its actions carry only its own id', async () => {
    const user = userEvent.setup();
    roster([stopped(), separate()]);
    renderPage();
    expect(screen.queryByTestId('med-row-also')).toBeNull();
    await chooseOn(user, '5:00 AM', 'Delete');
    expect(dialogText()).toContain('Delete Ibuprofen 800 mg at 5:00 AM?');
    expect(dialogText()).not.toContain('9:00 AM');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mockDeleteMutateAsync).toHaveBeenCalledTimes(1));
    expect(mockDeleteMutateAsync.mock.calls).toEqual([['circle-1', SEPARATE]]);
  });

  it('NEGATIVE an ENDED (not discontinued) twin is listed under Inactive too', () => {
    roster([
      ibu(STOPPED, '09:00:00', { medication_group_id: STOPPED, recurrence_end_date: '2026-01-01' }),
      separate(),
    ]);
    renderPage();
    expect(rows()).toEqual(['5:00 AM | Ibuprofen | 800 mg · Daily']);
    expect(within(inactiveRegion()).getAllByText('Ibuprofen')).toHaveLength(1);
  });

  it('NEGATIVE a stopped medication at a DIFFERENT dose still shows under Inactive', () => {
    roster([stopped({ medication_dosage: '200 mg' }), separate()]);
    renderPage();
    const inactive = screen.getByRole('region', { name: 'Inactive / Past medications' });
    expect(within(inactive).getByText('Ibuprofen')).toBeInTheDocument();
  });

  it('NEGATIVE with no active twin the stopped medication is listed, and Reactivate names only its time', async () => {
    const user = userEvent.setup();
    mockStatusMutateAsync.mockResolvedValue({ discontinued: false, affected_count: 1, series_count: 1 });
    roster([stopped()]);
    renderPage();
    const inactive = screen.getByRole('region', { name: 'Inactive / Past medications' });
    await user.click(within(inactive).getByRole('button', { name: 'More actions for Ibuprofen' }));
    await user.click(screen.getByRole('menuitem', { name: 'Reactivate' }));
    expect(dialogText()).toContain('Turn reminders back on for Ibuprofen 800 mg at 9:00 AM?');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reactivate' }));
    await waitFor(() => expect(mockStatusMutateAsync).toHaveBeenCalledTimes(1));
    expect(mockStatusMutateAsync.mock.calls[0]).toEqual(['circle-1', STOPPED, false, 'series']);
  });
});

describe('linked times with DIFFERENT doses: each row shows its OWN dose', () => {
  const at = (id: string, time: string, dose: string | null, extra: Partial<CalendarEvent> = {}): CalendarEvent =>
    ibu(id, time, { medication_group_id: OWNER, medication_dosage: dose as string, ...extra });

  // OWNER DECISION 2026-12-03: a different dose is a different medication, linked or not. Each dose is its
  // own entry, with no "also" line pointing at the other dose.
  it('NEGATIVE 10mg in the morning and 20mg at night (linked): two entries, neither says "also"', () => {
    roster([at(OWNER, '08:00:00', '10mg'), at(EVENING, '20:00:00', '20mg')]);
    renderPage();
    expect(rows()).toEqual([
      '8:00 AM | Ibuprofen | 10mg · Daily',
      '8:00 PM | Ibuprofen | 20mg · Daily',
    ]);
  });

  it('POSITIVE linked times with the same dose stay one entry even when spacing and capitals differ', () => {
    roster([at(OWNER, '08:00:00', '10 mg'), at(EVENING, '20:00:00', '10MG')]);
    renderPage();
    expect(rows()[0]).toMatch(/^8:00 AM \| Ibuprofen \| 10 mg · Daily \| also 8:00 PM$/);
  });

  it('POSITIVE a time renamed on its own stays in the entry and shows ITS name', () => {
    roster([at(OWNER, '08:00:00', '10mg'), at(EVENING, '20:00:00', '10mg', { medication_name: 'Advil', title: 'Advil' })]);
    renderPage();
    expect(rows()).toEqual([
      '8:00 AM | Ibuprofen | 10mg · Daily | also 8:00 PM',
      '8:00 PM | Advil | 10mg · Daily | also 8:00 AM',
    ]);
  });

  it('POSITIVE whichever row the server lists first, and from a logged child at an old dose', () => {
    roster([
      at('child', '20:00:00', '5mg', { parent_event_id: EVENING }),
      at(EVENING, '20:00:00', '20mg'),
      at(OWNER, '08:00:00', '10mg'),
    ]);
    renderPage();
    expect(rows().map((r) => r.split(' | ')[2])).toEqual(['10mg · Daily', '20mg · Daily']);
  });

  it('NEGATIVE a time with a blank dose shows none, never the other time\'s', () => {
    roster([at(OWNER, '08:00:00', '10mg'), at(EVENING, '20:00:00', null)]);
    renderPage();
    expect(rows().map((r) => r.split(' | ')[2])).toEqual(['10mg · Daily', 'Daily']);
  });

  it('NEGATIVE two stopped linked doses are two inactive entries, never "10mg, 20mg"', () => {
    const stop = { discontinued_at: '2026-07-20T12:00:00Z' };
    roster([at(EVENING, '20:00:00', '20mg', stop), at(OWNER, '08:00:00', '10mg', stop)]);
    renderPage();
    expect(screen.queryByText('10mg, 20mg')).not.toBeInTheDocument();
    expect(screen.getByText(/^10mg/)).toBeInTheDocument();
    expect(screen.getByText(/^20mg/)).toBeInTheDocument();
  });

  it('NEGATIVE same dose on every time: no dose beside the other times', () => {
    roster(linked());
    renderPage();
    expect(rows()[0]).toBe('8:00 AM | Ibuprofen | 800 mg · Daily | also 2:00 PM, 8:00 PM');
  });
});
