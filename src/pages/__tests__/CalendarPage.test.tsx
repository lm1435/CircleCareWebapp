import { apiClient } from '@/lib/api';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import '@/i18n';
import CalendarPage from '../CalendarPage';
import { ToastProvider } from '@/components/ui';
import { AddMenuContext } from '@/components/layout/AddMenuContext';
import {
  completeEvent,
  getCircleDetail,
  getEvents,
  type CalendarEvent,
} from '@/api/calendarEvents';

// Task 47 — CalendarPage: week/month toggle, date navigation changes the
// fetched range, event rendering with type/status styling, detail modal with
// focus management, timezone caption, current-time indicator only on today.

vi.mock('@/api/calendarEvents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/calendarEvents')>();
  return {
    ...actual,
    getEvents: vi.fn(),
    getCircleDetail: vi.fn(),
    completeEvent: vi.fn(),
  };
});

// useCircle (canEdit + members for the write flow) reads GET /circles/:id via
// @/api/circleMembers, and GET /circles via @/api/circles — under the same
// query keys as the calendar's own circle-detail fetch. Mock both so the
// shared-key queries resolve and never surface a network error.
vi.mock('@/api/circleMembers', () => ({
  getCircleDetail: vi.fn(),
}));
vi.mock('@/api/circles', () => ({
  getCircles: vi.fn(),
}));
// The detail modal now mounts EventNotesPanel (needs ToastProvider + React Query
// auth context); stub it so the page test stays focused on calendar behavior.
// The stub prints the event id it was handed: that id is the modal's SUBJECT,
// and it is otherwise invisible — a swapped subject with the same title reads
// identically on screen.
// The heading id below (`event-notes-heading`) mirrors the REAL
// EventNotesPanel's `aria-labelledby` target — the `?panel=notes` deep link
// (Task 26) scrolls to it, so the stub must carry it too or that assertion
// would pass against a heading that doesn't exist in production.
vi.mock('@/components/calendar/EventNotesPanel', () => ({
  EventNotesPanel: ({ eventId }: { eventId: string }) => (
    <div>
      <span data-testid="event-notes-subject">{eventId}</span>
      <h3 id="event-notes-heading">Notes</h3>
    </div>
  ),
}));
// The GettingStartedChecklist (rendered on the landing) reads emergency info; stub
// the fetcher so the page test doesn't make an unmocked network call. The checklist
// hides on its own (it stays open here with events present + no emergency info, but
// renders into a labelled region that doesn't collide with the assertions below).
vi.mock('@/api/emergencyInfo', () => ({
  getEmergencyInfo: vi.fn().mockResolvedValue(null),
}));

// The viewer's 12h/24h clock. Pin it here (the real hook reads the shared
// currentUser query) so every time label below is deterministic instead of
// depending on the runner's navigator.language.
const mockUseHourCycle = vi.fn();
vi.mock('@/hooks/useHourCycle', () => ({
  useHourCycle: () => mockUseHourCycle(),
}));

import { getCircleDetail as getMembersCircleDetail } from '@/api/circleMembers';
import { getCircles } from '@/api/circles';

const mockGetEvents = vi.mocked(getEvents);
const mockCompleteEvent = vi.mocked(completeEvent);
const mockGetCircleDetail = vi.mocked(getCircleDetail);
const mockGetMembersCircleDetail = vi.mocked(getMembersCircleDetail);
const mockGetCircles = vi.mocked(getCircles);

// Pin the "device" timezone to America/New_York (dev machine is
// America/Denver — tests must never depend on it). Only getDeviceTimezone
// calls resolvedOptions; format/formatToParts are unaffected.
vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
  timeZone: 'America/New_York',
} as Intl.ResolvedDateTimeFormatOptions);

const TZ = 'America/Chicago';
const CIRCLE = {
  id: 'circle-1',
  name: "Mom's Care",
  recipient_name: 'Mom',
  care_recipient_timezone: TZ,
  can_edit: false,
  view_only: false,
};

function makeEvent(overrides: Partial<CalendarEvent>): CalendarEvent {
  return {
    id: 'ev-x',
    circle_id: 'circle-1',
    event_type: 'medication',
    title: 'Event',
    scheduled_date: '2026-06-12',
    scheduled_time: '08:00:00',
    created_at: '2026-06-01T00:00:00Z',
    updated_at: '2026-06-01T00:00:00Z',
    ...overrides,
  };
}

// Friday 2026-06-12, 10:30 AM in Chicago. Week (Sun-first): Jun 7 – Jun 13.
const NOW_ISO = '2026-06-12T15:30:00Z';

const EVENTS: CalendarEvent[] = [
  makeEvent({
    id: 'ev-taken',
    title: 'Metformin',
    medication_name: 'Metformin',
    medication_dosage: '500mg',
    scheduled_time: '08:00:00',
    confirmation: { status: 'taken', confirmed_at: '2026-06-12T13:05:00Z', confirmed_by: 'u1' },
  }),
  makeEvent({
    id: 'ev-missed',
    title: 'Lisinopril',
    medication_name: 'Lisinopril',
    scheduled_date: '2026-06-11',
    scheduled_time: '09:00:00',
    confirmation: null,
  }),
  makeEvent({
    id: 'ev-pending',
    title: 'Vitamin D',
    medication_name: 'Vitamin D',
    scheduled_time: '20:00:00',
    confirmation: null,
  }),
  makeEvent({
    id: 'ev-skipped',
    title: 'Aspirin',
    medication_name: 'Aspirin',
    scheduled_time: '09:00:00',
    confirmation: { status: 'skipped', confirmed_at: '2026-06-12T14:10:00Z', confirmed_by: 'u1' },
  }),
  makeEvent({
    id: 'ev-appt',
    event_type: 'appointment',
    title: 'Dr. Smith',
    scheduled_time: '14:00:00',
    location: 'Clinic',
    description: 'Bring insurance card',
  }),
  makeEvent({
    id: 'ev-task',
    event_type: 'task',
    title: 'Pick up groceries',
    scheduled_date: '2026-06-10',
    scheduled_time: null, // all-day
  }),
];

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-search">{location.search}</div>;
}

// CalendarPage now calls useToast() unconditionally (Task 26's `?date=`
// deep-link miss toasts), so every render needs a ToastProvider — not just
// the write-flow one below.
// AppLayout's New menu (owner 2026-11-08): every Schedule add opens it through this context.
const mockOpenAddMenu = vi.fn();
const ADD_MENU = { openAddMenu: mockOpenAddMenu };

function renderPage(initialPath = '/circles/circle-1/calendar') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AddMenuContext.Provider value={ADD_MENU}>
          <MemoryRouter initialEntries={[initialPath]}>
            <LocationProbe />
            <Routes>
              <Route path="/circles/:circleId/calendar" element={<CalendarPage />} />
            </Routes>
          </MemoryRouter>
        </AddMenuContext.Provider>
      </ToastProvider>
    </QueryClientProvider>
  );
}

/**
 * Same page with edit access, for the write flows that mount
 * EventDetailActions / ConfirmMedDialog, and for the `?date&eventId&panel`
 * deep link (Task 26). The caller must also give `mockGetMembersCircleDetail`
 * a `can_edit: true` detail for the write-flow tests specifically.
 */
function renderEditablePage(initialPath = '/circles/circle-1/calendar') {
  return renderPage(initialPath);
}

beforeAll(() => {
  // Fake ONLY Date so "now"/"today" are deterministic while timers/waitFor
  // keep working normally.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW_ISO));
});

afterAll(() => {
  vi.useRealTimers();
});

const MEMBERS_DETAIL = {
  id: 'circle-1',
  name: "Mom's Care",
  recipient_name: 'Mom',
  recipient_photo_url: null,
  recipient_dob: null,
  recipient_conditions: null,
  owner_id: 'u1',
  created_at: '2026-01-01T00:00:00Z',
  is_self_care: false,
  care_recipient_timezone: TZ,
  members: [],
  access_level: 'view' as const,
  is_premium_circle: false,
  can_edit: false,
  view_only: false,
};

beforeEach(() => {
  mockUseHourCycle.mockReturnValue('12h');
  mockGetEvents.mockReset();
  mockCompleteEvent.mockReset();
  mockGetCircleDetail.mockReset();
  mockGetMembersCircleDetail.mockReset();
  mockGetCircles.mockReset();
  mockGetCircleDetail.mockResolvedValue(CIRCLE);
  mockGetMembersCircleDetail.mockResolvedValue(MEMBERS_DETAIL);
  mockGetCircles.mockResolvedValue([]);
  mockGetEvents.mockResolvedValue(EVENTS);
  // jsdom has no layout, so scrollIntoView doesn't exist — stub it so the
  // `?panel=notes` deep-link scroll (Task 26) doesn't throw.
  Element.prototype.scrollIntoView = vi.fn();
});

describe('CalendarPage', () => {
  // Wide-screen layout (2026-09-18): the calendar is the one page whose
  // content is a 7-column grid, so it alone widens from the shared
  // `max-w-5xl` (1024px) to `max-w-7xl` (1280px). ONE wrapper for both views
  // and the masthead, so switching Week/Month never changes the width and the
  // title/"Add event" stay flush with the grid edges.
  it('caps the whole page (masthead + both views) at max-w-7xl, not the shared max-w-5xl', async () => {
    renderPage();
    const weekGrid = await screen.findByRole('grid', { name: 'Week view calendar' });
    const wrapper = weekGrid.closest('div.mx-auto') as HTMLElement;
    expect(wrapper).not.toBeNull();
    expect(wrapper).toHaveClass('w-full', 'max-w-7xl');
    expect(wrapper).not.toHaveClass('max-w-5xl');
    expect(within(wrapper).getByRole('heading', { level: 1, name: 'Calendar' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Month' }));
    const monthGrid = await screen.findByRole('grid', { name: /month/i });
    expect(monthGrid.closest('div.mx-auto')).toBe(wrapper);
  });

  it('renders the week view by default with the timezone caption', async () => {
    renderPage();

    expect(await screen.findByRole('grid', { name: 'Week view calendar' })).toBeInTheDocument();
    // Day | Week | Month is the `UnderlineTabs` control (care shifts W3): a
    // tablist of tabs, Week selected by default.
    const dayTab = screen.getByRole('tab', { name: 'Day' });
    const weekTab = screen.getByRole('tab', { name: 'Week' });
    const monthTab = screen.getByRole('tab', { name: 'Month' });
    expect(dayTab).toHaveAttribute('aria-selected', 'false');
    expect(weekTab).toHaveAttribute('aria-selected', 'true');
    expect(monthTab).toHaveAttribute('aria-selected', 'false');
    expect(
      within(screen.getByRole('tablist', { name: 'Calendar view' }))
        .getAllByRole('tab')
        .map((tab) => tab.textContent)
    ).toEqual([
      'Day',
      'Week',
      'Month',
    ]);

    // Times shown in the CARE RECIPIENT's timezone
    expect(screen.getByText('Times shown in Chicago')).toBeInTheDocument();

    // Fetched the visible Sunday-first week in the recipient timezone
    expect(mockGetEvents).toHaveBeenCalledWith('circle-1', {
      start_date: '2026-06-07',
      end_date: '2026-06-13',
    include_deleted_past: 1,
    });
    expect(screen.getByRole('heading', { name: 'Jun 7 – Jun 13, 2026' })).toBeInTheDocument();
  });

  // Owner 2026-11-07 (option C): the subtitle summarises the shown window, per view.
  it('the subtitle is a live summary per view: week, month and day', async () => {
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });
    expect(screen.getByTestId('page-subtitle')).toHaveTextContent(/^.*(dose|appointment|task).* this week$/);
    fireEvent.click(screen.getByRole('tab', { name: 'Month' }));
    await screen.findByRole('grid', { name: /month/i });
    expect(screen.getByTestId('page-subtitle')).toHaveTextContent(/this month$/);
    fireEvent.click(screen.getByRole('tab', { name: 'Day' }));
    await screen.findByTestId('day-view');
    expect(screen.getByTestId('page-subtitle')).toHaveTextContent(/(today|on this day)$/);
  });

  it('prefetches the adjacent week windows after the visible one loads', async () => {
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    expect(mockGetEvents).toHaveBeenCalledWith('circle-1', {
      start_date: '2026-05-31',
      end_date: '2026-06-06',
    include_deleted_past: 1,
    });
    expect(mockGetEvents).toHaveBeenCalledWith('circle-1', {
      start_date: '2026-06-14',
      end_date: '2026-06-20',
    include_deleted_past: 1,
    });
  });

  it('toggles to month view and fetches the full 6-week grid range', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    await user.click(screen.getByRole('tab', { name: 'Month' }));

    expect(await screen.findByRole('grid', { name: 'Month view calendar' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Month' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Week' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('heading', { name: 'June 2026' })).toBeInTheDocument();

    expect(mockGetEvents).toHaveBeenCalledWith('circle-1', {
      start_date: '2026-05-31',
      end_date: '2026-07-11',
    include_deleted_past: 1,
    });
  });

  it('disables Today on load and re-enables it once the anchor moves', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    const todayButton = screen.getByRole('button', { name: 'Today' });
    expect(todayButton).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Next week' }));
    expect(todayButton).toBeEnabled();

    await user.click(todayButton);
    expect(todayButton).toBeDisabled();
  });

  // Mobile `DateNavHeader` parity: transparent 1px-line pill, r6, min-height
  // 32, 12/600 ink (spec §6.4).
  it('renders the Today pill with mobile DateNavHeader classes, on a 44px hit area', async () => {
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    // The visible pill is drawn on an inner span (mobile-parity 32px);
    // the BUTTON itself carries the 44px tap target (WCAG 2.5.5).
    const todayButton = screen.getByRole('button', { name: 'Today' });
    expect(todayButton.className).toContain('min-h-[44px]');

    const pill = todayButton.firstElementChild as HTMLElement;
    expect(pill.className).toContain('rounded-[6px]');
    expect(pill.className).toContain('border-line');
    expect(pill.className).toContain('min-h-[32px]');
    expect(pill.className).toContain('text-xs');
    expect(pill.className).toContain('font-semibold');
    expect(pill.className).toContain('text-ink');
  });

  // Regression (2026-09-05): at 390px the SegmentedControl clipped off the
  // right edge instead of wrapping to its own row. A follow-up fix found
  // `flex-wrap` alone never actually broke the line (see CalendarPage.tsx's
  // comment on this row) — jsdom can't measure layout, so this asserts the
  // STRUCTURAL classes (forced `flex-col` below 480px) rather than pixels;
  // the real-browser proof lives in the Playwright verification, not here.
  it('stacks the toolbar into two full-width rows below 480px, instead of relying on flex-wrap alone', async () => {
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    const toggleWrap = screen.getByTestId('calendar-view-toggle-wrap');
    expect(toggleWrap.className).toContain('max-[480px]:w-full');
    expect(toggleWrap.className).toContain('max-[480px]:order-last');
    expect(toggleWrap.className).toContain('w-64');

    const row = toggleWrap.parentElement as HTMLElement;
    expect(row.className).toContain('flex-wrap');
    expect(row.className).toContain('max-[480px]:flex-col');
    expect(row.className).toContain('max-[480px]:items-stretch');

    const todayNavGroup = screen.getByRole('button', { name: 'Today' })
      .parentElement as HTMLElement;
    expect(todayNavGroup.className).toContain('min-w-0');
    expect(todayNavGroup.className).toContain('flex-1');
    expect(todayNavGroup.className).toContain('max-[480px]:w-full');
  });

  // Gutter regression (2026-09-18): the body padded `md:px-8` while the
  // PageMasthead above it pads `px-5` at every width, so from 768px up the
  // toolbar and grid sat 12px inside the title and the "Add event" button
  // (measured at 1280: title x=292 vs grid x=304; button right 1260 vs grid
  // right 1248). Every other masthead page pads its content `px-5` only.
  it('pads the calendar body with the masthead gutter (px-5) at every width', async () => {
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    // toggle wrap -> toolbar row -> pinned bar -> page body
    const body = screen.getByTestId('calendar-view-toggle-wrap').parentElement?.parentElement
      ?.parentElement as HTMLElement;
    expect(body.className).toContain('px-5');
    expect(body.className).not.toMatch(/\b(?:sm|md|lg|xl):px-/);
  });

  it('disables Today after next then prev lands back on today, even with a non-null override', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    const todayButton = screen.getByRole('button', { name: 'Today' });
    await user.click(screen.getByRole('button', { name: 'Next week' }));
    expect(todayButton).toBeEnabled();

    // The anchor override is non-null here (an explicit prev step, not a
    // reset to null) but it resolves to today's date — Today must compare
    // the RESOLVED anchor against today, not just check for a null override.
    await user.click(screen.getByRole('button', { name: 'Previous week' }));
    expect(todayButton).toBeDisabled();
  });

  it('navigates prev/next/today and changes the fetched range', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    await user.click(screen.getByRole('button', { name: 'Next week' }));
    expect(await screen.findByRole('heading', { name: 'Jun 14 – Jun 20, 2026' })).toBeInTheDocument();
    expect(mockGetEvents).toHaveBeenCalledWith('circle-1', {
      start_date: '2026-06-14',
      end_date: '2026-06-20',
    include_deleted_past: 1,
    });

    await user.click(screen.getByRole('button', { name: 'Previous week' }));
    expect(await screen.findByRole('heading', { name: 'Jun 7 – Jun 13, 2026' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next week' }));
    await user.click(screen.getByRole('button', { name: 'Today' }));
    expect(await screen.findByRole('heading', { name: 'Jun 7 – Jun 13, 2026' })).toBeInTheDocument();
  });

  it('renders events with type and medication status styling', async () => {
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    // Pending/missed med blocks are SOLID clay with white text. Done events
    // (taken/skipped) use the muted soft-tint + deep-text treatment (WCAG AA —
    // never white-on-light or opacity). Status is also exposed via data attrs.
    const taken = screen.getByRole('button', { name: /Metformin/ });
    expect(taken).toHaveAttribute('data-event-type', 'medication');
    expect(taken).toHaveAttribute('data-med-status', 'taken');
    expect(taken.className).toContain('bg-clay-soft');
    expect(taken.className).toContain('text-clay-deep');
    expect(taken.className).not.toContain('text-on-fill');

    const missed = screen.getByRole('button', { name: /Lisinopril/ });
    expect(missed).toHaveAttribute('data-med-status', 'missed');
    // Soft clay tint + left bar (owner 2026-11-07), not the heavy brown slab.
    expect(missed.className).toContain('bg-clay-soft');
    expect(missed.className).toContain('border-l-[3px]');
    expect(missed.className).not.toContain('text-on-fill');

    const pending = screen.getByRole('button', { name: /Vitamin D/ });
    expect(pending).toHaveAttribute('data-med-status', 'pending');
    expect(pending.className).toContain('bg-clay-soft');
    expect(pending.className).not.toContain('text-on-fill');

    const skipped = screen.getByRole('button', { name: /Aspirin/ });
    expect(skipped).toHaveAttribute('data-med-status', 'skipped');
    expect(skipped.className).toContain('bg-clay-soft');
    expect(skipped.className).toContain('text-clay-deep');

    const appointment = screen.getByRole('button', { name: /Dr\. Smith/ });
    expect(appointment).toHaveAttribute('data-event-type', 'appointment');
    expect(appointment).not.toHaveAttribute('data-med-status');

    // All-day task renders in the all-day row
    const task = screen.getByRole('button', { name: /Pick up groceries/ });
    expect(task).toHaveAttribute('data-event-type', 'task');
  });

  it('shows the current-time indicator only on today (in the recipient timezone)', async () => {
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    const indicators = screen.getAllByTestId('current-time-indicator');
    expect(indicators).toHaveLength(1);
    expect(indicators[0].closest('[data-date]')).toHaveAttribute('data-date', '2026-06-12');
  });

  it('opens the detail modal with event details and manages focus', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    const trigger = screen.getByRole('button', { name: /Dr\. Smith/ });
    await user.click(trigger);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: /Dr\. Smith/ })).toBeInTheDocument();
    expect(within(dialog).getByText('Appointment')).toBeInTheDocument();
    expect(within(dialog).getByTestId('event-detail-date')).toHaveTextContent(/^Fri, Jun 12(, 2026)?$/);
    expect(within(dialog).getByTestId('event-detail-time')).toHaveTextContent(/2:00 PM \(Chicago\)/);
    expect(within(dialog).getByText('Clinic')).toBeInTheDocument();
    expect(within(dialog).getByText('Bring insurance card')).toBeInTheDocument();
    // Read-only: download-the-app CTA in the footer slot
    expect(within(dialog).getByText('Get the full experience.')).toBeInTheDocument();

    // Focus moved into the dialog (close button)
    const closeButton = within(dialog).getByRole('button', { name: 'Close event details' });
    expect(closeButton).toHaveFocus();

    // Escape closes and focus returns to the trigger
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('shows the rich empty state when the window has no events', async () => {
    mockGetEvents.mockResolvedValue([]);
    renderPage();

    expect(await screen.findByText('No events this week')).toBeInTheDocument();
    // Read-only viewer (can_edit: false) sees the descriptive hint, no Add CTA.
    expect(
      screen.getByText("When the care team adds medications or appointments, they'll show up here.")
    ).toBeInTheDocument();
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
  });

  it('shows the error state and recovers on retry', async () => {
    // Both the calendar window AND the GettingStartedChecklist's wide-window
    // presence query call getEvents — reject ALL calls (not once) so the
    // calendar's own query actually lands in its error state.
    mockGetEvents.mockRejectedValue(new Error('network down'));
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText("Couldn't load the calendar")).toBeInTheDocument();

    mockGetEvents.mockResolvedValue(EVENTS);
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('grid', { name: 'Week view calendar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Metformin/ })).toBeInTheDocument();
  });

  describe('Day view', () => {
    it('Day tab fetches that single date and keeps the anchor when switching', async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole('grid', { name: 'Week view calendar' });

      await user.click(screen.getByRole('tab', { name: 'Day' }));
      expect(await screen.findByTestId('day-view')).toBeInTheDocument();
      expect(mockGetEvents).toHaveBeenCalledWith('circle-1', {
        start_date: '2026-06-12',
        end_date: '2026-06-12',
      include_deleted_past: 1,
      });
      expect(screen.getByTestId('day-view-title')).toHaveTextContent('Today, Friday');

      // Back to Week: same shared date, so the same Sun-first week.
      await user.click(screen.getByRole('tab', { name: 'Week' }));
      expect(await screen.findByRole('grid', { name: 'Week view calendar' })).toBeInTheDocument();
    });

    it('prev / next / Today move the shared date by one day and fetch it', async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole('grid', { name: 'Week view calendar' });
      await user.click(screen.getByRole('tab', { name: 'Day' }));
      await screen.findByTestId('day-view');

      await user.click(screen.getByRole('button', { name: 'Next day' }));
      expect(mockGetEvents).toHaveBeenCalledWith('circle-1', {
        start_date: '2026-06-13',
        end_date: '2026-06-13',
      include_deleted_past: 1,
      });
      await waitFor(() =>
        expect(screen.getByTestId('day-view-title')).toHaveTextContent('Tomorrow, Saturday')
      );
      await user.click(screen.getByRole('button', { name: 'Previous day' }));
      await user.click(screen.getByRole('button', { name: 'Previous day' }));
      await waitFor(() =>
        expect(screen.getByTestId('day-view-title')).toHaveTextContent('Yesterday, Thursday')
      );
      await user.click(screen.getByRole('button', { name: 'Today' }));
      await waitFor(() =>
        expect(screen.getByTestId('day-view-title')).toHaveTextContent('Today, Friday')
      );
    });

    it('Week: clicking a day header opens Day for that date', async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole('grid', { name: 'Week view calendar' });

      await user.click(screen.getByRole('button', { name: 'Wednesday, June 10' }));

      expect(screen.getByRole('tab', { name: 'Day' })).toHaveAttribute('aria-selected', 'true');
      await waitFor(() =>
        // Short month since 67655c1 (mobile formatDayTitle parity).
        expect(screen.getByTestId('day-view-title')).toHaveTextContent('Wednesday, Jun 10')
      );
      expect(mockGetEvents).toHaveBeenCalledWith('circle-1', {
        start_date: '2026-06-10',
        end_date: '2026-06-10',
      include_deleted_past: 1,
      });
    });

    it('arrow keys move between the Day, Week and Month tabs', async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole('grid', { name: 'Week view calendar' });

      screen.getByRole('tab', { name: 'Week' }).focus();
      await user.keyboard('{ArrowLeft}');
      expect(screen.getByRole('tab', { name: 'Day' })).toHaveAttribute('aria-selected', 'true');
      await user.keyboard('{End}');
      expect(screen.getByRole('tab', { name: 'Month' })).toHaveAttribute('aria-selected', 'true');
    });

    it('shows the empty state with an Add CTA for an editor on an empty day', async () => {
      const user = userEvent.setup();
      mockGetMembersCircleDetail.mockResolvedValue({ ...MEMBERS_DETAIL, can_edit: true });
      renderPage();
      await screen.findByRole('grid', { name: 'Week view calendar' });
      mockGetEvents.mockResolvedValue([]);

      await user.click(screen.getByRole('tab', { name: 'Day' }));
      expect(await screen.findByText('Nothing scheduled for this day')).toBeInTheDocument();
      expect(
        await within(screen.getByTestId('day-view')).findByRole('button', { name: 'Add event' })
      ).toBeInTheDocument();
    });
  });

  it('month view: clicking a day opens the Day view for that date', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    await user.click(screen.getByRole('tab', { name: 'Month' }));
    await screen.findByRole('grid', { name: 'Month view calendar' });

    // Day cell aria-label includes the date and event count (Jun 12 has 4)
    await user.click(screen.getByRole('button', { name: 'Friday, June 12, 4 events' }));

    expect(screen.getByRole('tab', { name: 'Day' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('day-view')).toBeInTheDocument();
    expect(screen.getByTestId('day-view-title')).toHaveTextContent('Today, Friday');
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    const dayEvent = within(screen.getByTestId('day-view')).getByRole('button', {
      name: /Metformin/,
    });

    // Click-through to the detail modal (same as from Week)
    await user.click(dayEvent);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: /Metformin/ })).toBeInTheDocument();
    expect(within(dialog).getByText('Taken at 8:05 AM (Chicago)')).toBeInTheDocument();
  });

  // The point of the device-aware clock: a 24h viewer must see 24-hour times on
  // EVERY calendar surface. This walks week chip → detail modal → month panel
  // so an un-wired surface fails here rather than shipping silently in 12h.
  it('renders the week chip, detail modal, and month panel in 24-hour time', async () => {
    mockUseHourCycle.mockReturnValue('24h');
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    // WeekView chip → formatEventTimeCompact
    const trigger = screen.getByRole('button', { name: /Vitamin D, Medication, 20:00 \(Chicago\)/ });
    expect(screen.queryByRole('button', { name: /8:00 PM \(Chicago\)/ })).not.toBeInTheDocument();

    // EventDetailModal → formatEventTimeForDisplay (dual: Chicago + New_York)
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('20:00 (Chicago) / 21:00 (New York)')).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: 'Escape' });

    // DayView row → formatEventTimeCompact
    await user.click(screen.getByRole('tab', { name: 'Month' }));
    await screen.findByRole('grid', { name: 'Month view calendar' });
    await user.click(screen.getByRole('button', { name: 'Friday, June 12, 4 events' }));
    const dayView = await screen.findByTestId('day-view');
    expect(
      within(dayView).getByRole('button', { name: /Metformin, Medication, 08:00 \(Chicago\)/ })
    ).toBeInTheDocument();
  });

  // ==========================================================================
  // A dose of an INACTIVE medication is still loggable from the calendar
  // --------------------------------------------------------------------------
  // The calendar fetches WITHOUT `includeDiscontinued`, and the backend keeps
  // only the occurrences that were DUE before the stop instant — so everything
  // the grid shows is confirmable. Suppressing the control here (the earlier
  // behaviour) meant a dose really given but not yet logged when the medication
  // was stopped could never be logged, and stayed scheduled-and-missed in the
  // adherence report a clinician reads.
  // ==========================================================================
  it('logs a dose of an INACTIVE medication from the calendar detail modal', async () => {
    const user = userEvent.setup();
    mockGetMembersCircleDetail.mockResolvedValue({ ...MEMBERS_DETAIL, can_edit: true });
    mockGetEvents.mockResolvedValue([
      makeEvent({
        id: 'ev-inactive',
        title: 'Warfarin',
        medication_name: 'Warfarin',
        medication_dosage: '5mg',
        // Yesterday in the recipient timezone, before the stop instant below —
        // exactly the dose the backend still returns and still accepts.
        scheduled_date: '2026-06-11',
        scheduled_time: '08:00:00',
        discontinued_at: '2026-06-11T18:00:00Z',
        confirmation: null,
      }),
    ]);

    renderEditablePage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    // The chip says "Inactive" in TEXT, in its accessible name — never colour
    // alone (WCAG 2.1 AA 1.4.1). That does not change here.
    const chip = await screen.findByRole('button', { name: /Warfarin.*Inactive/ });
    await user.click(chip);

    const detail = await screen.findByRole('dialog');
    expect(within(detail).getByText('Inactive')).toBeInTheDocument();

    // ...and the dose can still be answered.
    await user.click(within(detail).getByRole('button', { name: 'Mark Warfarin as taken' }));

    // The detail modal steps aside so the confirm dialog is never a modal
    // inside a modal (two focus traps fighting over Tab/Escape).
    expect(
      await screen.findByRole('dialog', { name: 'Confirm medication' })
    ).toBeInTheDocument();
  });

  // The masthead's right action renders TWICE (spec §5.4: the round chrome
  // control below xl, a labelled button at xl) — both open the New menu (owner
  // 2026-11-08, mobile parity), never the full "New event" form, and neither
  // renders at all for a read-only member. (The in-page outline "Add event"
  // under the week carries a testid.)
  it("masthead right action opens the New menu (entry 'header'), never the full form", async () => {
    const user = userEvent.setup();
    mockGetMembersCircleDetail.mockResolvedValue({ ...MEMBERS_DETAIL, can_edit: true });
    renderEditablePage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    const addButtons = screen
      .getAllByRole('button', { name: 'Add event' })
      .filter((b) => !b.hasAttribute('data-testid'));
    expect(addButtons).toHaveLength(2);
    mockOpenAddMenu.mockClear();
    await user.click(addButtons[0]);
    await user.click(addButtons[1]);
    expect(mockOpenAddMenu).toHaveBeenCalledTimes(2);
    expect(mockOpenAddMenu).toHaveBeenNthCalledWith(1, { entry: 'header' });
    expect(mockOpenAddMenu).toHaveBeenNthCalledWith(2, { entry: 'header' });
    expect(screen.queryByRole('dialog', { name: 'New event' })).not.toBeInTheDocument();
  });

  // REMOVED 1.4.4 (owner): the "Reminders go to you" line (no care recipient, no responsible member). The
  // medication form already explains who gets reminders. NEGATIVE: the exact state that used to show it (the
  // signed-in OWNER of an editable circle with no members marked, medications in the window, nothing dismissed).
  it('never shows the "Reminders go to you" notice, even to an owner with medications and no care recipient', async () => {
    const { useAuthStore } = await import('@/store/authStore');
    useAuthStore.setState({ user: { id: 'u1' } as never });
    localStorage.clear();
    const ownerRow = { id: 'u1', user_id: 'u1', role: 'owner', first_name: 'Ana', is_care_recipient: false, is_medication_responsible: false };
    mockGetMembersCircleDetail.mockResolvedValue({ ...MEMBERS_DETAIL, can_edit: true, access_level: 'edit', members: [ownerRow] } as never);
    mockGetCircleDetail.mockResolvedValue({ ...CIRCLE, can_edit: true, owner_id: 'u1' } as never);
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });
    expect(screen.getByRole('button', { name: /Metformin/ })).toBeInTheDocument();
    expect(screen.queryByText('Reminders go to you')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reminder-routing-notice')).not.toBeInTheDocument();
  });

  it('renders no masthead Add-event action for a read-only member', async () => {
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });

    expect(screen.queryByRole('button', { name: 'Add event' })).not.toBeInTheDocument();
  });

  // ==========================================================================
  // COMPLETING FROM THE DETAIL MODAL SHOWS IN THE OPEN MODAL.
  //
  // The write always worked — the row was stamped in the database — but the
  // modal is rendered from `selectedEvent`, a SNAPSHOT this page sets once,
  // when the chip is clicked, and never re-read from the refreshed cache. So
  // the "Completed on" row did not appear and Mark complete stayed live until
  // the modal was closed and reopened: a working fix that reads as broken, and
  // an invitation to click complete a second time.
  //
  // `getEvents` deliberately keeps resolving the UNCOMPLETED list in both tests
  // below, so nothing here can pass by accident on the post-mutation refetch —
  // the only new information in the process is the mutation's response.
  // ==========================================================================
  describe('completing from the detail modal, without a close/reopen', () => {
    it('a PHYSICAL one-off task stamps the open modal in place', async () => {
      const user = userEvent.setup();
      mockGetMembersCircleDetail.mockResolvedValue({ ...MEMBERS_DETAIL, can_edit: true });
      const task = makeEvent({
        id: 'ev-open-task',
        event_type: 'task',
        title: 'Pick up groceries',
        scheduled_date: '2026-06-12',
        scheduled_time: null,
        completed_at: null,
      });
      mockGetEvents.mockResolvedValue([task]);
      mockCompleteEvent.mockResolvedValue({
        ...task,
        completed_at: '2026-06-12T16:00:00Z',
        completed_by: 'u1',
      });

      renderEditablePage();
      await screen.findByRole('grid', { name: 'Week view calendar' });
      await user.click(screen.getByRole('button', { name: /Pick up groceries/ }));

      const detail = await screen.findByRole('dialog');
      // Nothing claims completion yet.
      expect(within(detail).queryByText('Completed on')).toBeNull();

      await user.click(within(detail).getByRole('button', { name: 'Done' }));

      // The SAME dialog — never closed, never reopened — now carries the row.
      expect(await within(detail).findByText('Completed on')).toBeInTheDocument();
      // 2026-06-12T16:00:00Z is Jun 12 in America/Chicago (the recipient's
      // timezone, never the viewer's device clock).
      expect(within(detail).getByText(/Jun 12, 2026/)).toBeInTheDocument();
      // ...and the action that just succeeded stops offering itself again.
      expect(within(detail).queryByRole('button', { name: 'Done' })).toBeNull();
    });

    it('a VIRTUAL occurrence stamps the open modal from the row the server CREATED', async () => {
      const user = userEvent.setup();
      mockGetMembersCircleDetail.mockResolvedValue({ ...MEMBERS_DETAIL, can_edit: true });
      // A day past the materializer's 3-day horizon: the backend synthesises
      // this with a composite id (`${parentId}_${date}`) that matches no `id`
      // column, so the client posts the SERIES ROOT plus the date.
      const virtual = makeEvent({
        id: 'parent-1_2026-06-13',
        parent_event_id: 'parent-1',
        is_virtual: true,
        event_type: 'task',
        title: 'Water the plants',
        recurrence_rule: 'daily',
        scheduled_date: '2026-06-13',
        scheduled_time: null,
        completed_at: null,
      });
      mockGetEvents.mockResolvedValue([virtual]);
      // THE SERVER MATERIALIZED THE DAY. The response is a brand-new physical
      // row with an id the client has never seen — there was no
      // `calendarEvent(circleId, 'parent-1_2026-06-13')` cache entry, and the
      // id that WAS posted ('parent-1') describes the series, not this day. So
      // the response is the only thing that can refresh the modal.
      //
      // AND IT IS NOT THE SAME ROW. A materialized child is physical, not
      // virtual; it carries no recurrence of its own (the series lives on the
      // root); and here the server has also handed back a title and a
      // description the open modal never showed. If the response were merely a
      // stamped copy of `virtual`, merging the WHOLE row (keeping only the id)
      // would look identical on screen and pass — so every field below differs
      // from the subject, and only `completed_at` / `completed_by` may reach it.
      mockCompleteEvent.mockResolvedValue({
        ...virtual,
        id: 'child-created-0613',
        parent_event_id: 'parent-1',
        is_virtual: false,
        recurrence_rule: null,
        title: 'Water the plants (materialized)',
        description: 'Row created by the completion request',
        completed_at: '2026-06-13T17:00:00Z',
        completed_by: 'u1',
      });

      renderEditablePage();
      await screen.findByRole('grid', { name: 'Week view calendar' });
      await user.click(screen.getByRole('button', { name: /Water the plants/ }));

      const detail = await screen.findByRole('dialog');
      expect(within(detail).queryByText('Completed on')).toBeNull();
      expect(within(detail).getByTestId('event-notes-subject')).toHaveTextContent(
        'parent-1_2026-06-13'
      );
      // The subject's own rows, before: there is a recurrence to lose.
      expect(within(detail).getByText('Repeats')).toBeInTheDocument();
      expect(within(detail).getByText('Daily')).toBeInTheDocument();

      await user.click(within(detail).getByRole('button', { name: 'Done' }));

      // Request shape unchanged: root + the occurrence's own date.
      await waitFor(() =>
        expect(mockCompleteEvent).toHaveBeenCalledWith('circle-1', 'parent-1', '2026-06-13')
      );

      expect(await within(detail).findByText('Completed on')).toBeInTheDocument();
      expect(within(detail).getByText(/Jun 13, 2026/)).toBeInTheDocument();
      // Still the occurrence the caregiver opened — the new row's id is used
      // for its completion fields only, never to swap the modal's subject.
      // The SUBJECT ID is read off what the notes panel was handed: adopting
      // the returned row would put 'child-created-0613' here.
      expect(within(detail).getByTestId('event-notes-subject')).toHaveTextContent(
        'parent-1_2026-06-13'
      );
      // And none of the returned row's OTHER fields — a merge that kept the id
      // but spread the rest would retitle the modal, drop its Repeats row and
      // add a description the subject never had.
      expect(within(detail).getByTestId('event-detail-title')).toHaveTextContent(/^Water the plants$/);
      expect(within(detail).queryByText('Water the plants (materialized)')).toBeNull();
      expect(within(detail).getByText('Repeats')).toBeInTheDocument();
      expect(within(detail).getByText('Daily')).toBeInTheDocument();
      expect(within(detail).queryByText('Row created by the completion request')).toBeNull();
      expect(within(detail).queryByRole('button', { name: 'Done' })).toBeNull();
    });
  });
});

// ============================================================================
// Notes-first-class (docs/plans/notes-first-class.md, Slice 2, Task 26): a
// `?date=&eventId=&panel=` deep link from an Activity note row moves the view
// to that date's week, opens the matching event's detail modal, scrolls to
// its notes panel when `panel=notes`, and clears the params afterward. A
// miss (nothing on that date matches the id) toasts instead of opening
// anything.
// ============================================================================
describe('CalendarPage — note deep link (Task 26)', () => {
  it('opens the detail modal for a non-recurring event on its own date, scrolls to notes, and clears the params', async () => {
    renderEditablePage('/circles/circle-1/calendar?date=2026-06-12&eventId=ev-appt&panel=notes');

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: /Dr\. Smith/ })).toBeInTheDocument();

    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    const notesHeading = document.getElementById('event-notes-heading');
    expect(notesHeading).not.toBeNull();
    expect(
      (Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>).mock.instances
    ).toContain(notesHeading);

    // Params scrubbed (replace) so a re-render never re-opens the modal.
    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent(''));
  });

  it('opens the modal for a recurring series’ virtual occurrence, addressed by the SERIES ROOT id + that date', async () => {
    // The activity feed's `note_target.event_id` is always the series ROOT
    // (parent_event_id ?? id) — never the virtual/physical instance the note
    // itself lives on — so the match must be root-on-its-date OR
    // child/virtual-whose-parent-is-the-root on that date, never bare id
    // equality against the instance.
    const virtual = makeEvent({
      id: 'parent-1_2026-06-19',
      parent_event_id: 'parent-1',
      is_virtual: true,
      event_type: 'task',
      title: 'Water the plants',
      recurrence_rule: 'daily',
      scheduled_date: '2026-06-19',
      scheduled_time: null,
    });
    mockGetEvents.mockResolvedValue([virtual]);

    renderEditablePage('/circles/circle-1/calendar?date=2026-06-19&eventId=parent-1&panel=notes');

    // The view moved to the week containing 2026-06-19 (Jun 14 - Jun 20).
    expect(
      await screen.findByRole('heading', { name: 'Jun 14 – Jun 20, 2026' })
    ).toBeInTheDocument();

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: /Water the plants/ })).toBeInTheDocument();
    // The notes panel was opened for the VIRTUAL instance (its own date), not
    // the bare root id — same instance-scoping rule EventDetailModal already
    // applies to a click from the grid.
    expect(within(dialog).getByTestId('event-notes-subject')).toHaveTextContent(
      'parent-1_2026-06-19'
    );

    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent(''));
  });

  it('shows the removed state and opens no modal when nothing on that date matches the id', async () => {
    renderEditablePage(
      '/circles/circle-1/calendar?date=2026-06-12&eventId=does-not-exist&panel=notes'
    );

    const removed = await screen.findByTestId('removed-state');
    expect(within(removed).getByRole('heading', { name: 'This was removed' })).toBeInTheDocument();
    expect(within(removed).getByText('It was deleted or is no longer scheduled.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent(''));
  });

  // Daily update (docs/plans/daily-update.md "Design v2 B2"): a completed
  // task is opened BY ID — its date is read from GET /events/:id, never from
  // the update page — and a deleted one reads "This item is no longer available.".
  it('`?eventId=` alone: reads the row\'s date, moves to its week and opens it', async () => {
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === '/circles/circle-1/events/ev-task') {
        return { success: true, data: { event: { id: 'ev-task', scheduled_date: '2026-06-10' } } } as never;
      }
      return undefined as never;
    });
    renderEditablePage('/circles/circle-1/calendar?eventId=ev-task');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: /Pick up groceries/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent(''));
  });

  it('`?eventId=` alone for a deleted row: the removed state, no modal', async () => {
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === '/circles/circle-1/events/gone') {
        throw { success: false, error: { code: 'NOT_FOUND', message: 'x' } };
      }
      return undefined as never;
    });
    renderEditablePage('/circles/circle-1/calendar?eventId=gone');
    expect(await screen.findByText('This was removed')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent(''));
  });

  it('a missed link from an email adds the "From your email" line with the linked date; OK dismisses', async () => {
    renderEditablePage('/circles/circle-1/calendar?date=2026-06-12&eventId=does-not-exist&src=weekly_digest');
    const removed = await screen.findByTestId('removed-state');
    expect(within(removed).getByTestId('removed-state-context')).toHaveTextContent(/^From your email · .*2026/);
    await userEvent.click(within(removed).getByRole('button', { name: 'OK' }));
    expect(screen.queryByTestId('removed-state')).not.toBeInTheDocument();
  });

  it('email_link_opened: a gone item reports landed + target_found false; a found one reports true (once each)', async () => {
    const { Analytics } = await import('@/lib/analytics');
    const { __resetEmailLinkLandingForTests } = await import('@/lib/emailLinkLanding');
    __resetEmailLinkLandingForTests();
    const spy = vi.spyOn(Analytics, 'emailLinkOpened').mockImplementation(() => undefined);
    try {
      const gone = renderEditablePage(
        '/circles/circle-1/calendar?date=2026-06-12&eventId=does-not-exist&src=weekly_digest'
      );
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
      mockGetEvents.mockResolvedValue([
        makeEvent({
          id: 'parent-1_2026-06-19',
          parent_event_id: 'parent-1',
          is_virtual: true,
          event_type: 'task',
          title: 'Water the plants',
          recurrence_rule: 'daily',
          scheduled_date: '2026-06-19',
          scheduled_time: null,
        }),
      ]);
      renderEditablePage(
        '/circles/circle-1/calendar?date=2026-06-19&eventId=parent-1&src=weekly_digest'
      );
      await screen.findByRole('dialog');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(expect.objectContaining({ landed: true, targetFound: true }));
    } finally {
      spy.mockRestore();
    }
  });

  it('without `src` the removed state has no email context line', async () => {
    renderEditablePage('/circles/circle-1/calendar?date=2026-06-12&eventId=does-not-exist');
    const removed = await screen.findByTestId('removed-state');
    expect(within(removed).queryByTestId('removed-state-context')).not.toBeInTheDocument();
  });

  it('ignores a deep link with no `date`/`eventId` — page renders normally, no toast', async () => {
    renderEditablePage('/circles/circle-1/calendar');
    await screen.findByRole('grid', { name: 'Week view calendar' });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByTestId('removed-state')).not.toBeInTheDocument();
  });
});

// ONE ADD PATTERN (owner 2026-11-08, mobile parity): an OUTLINE "Add event" AFTER the Day list /
// the Week grid (the same New menu as the header); Month has none (header only); read-only: none.
describe('CalendarPage — in-page "Add event"', () => {
  beforeEach(() => {
    mockGetMembersCircleDetail.mockResolvedValue({ ...MEMBERS_DETAIL, can_edit: true });
    mockOpenAddMenu.mockClear();
  });

  it('Week: outline, after the grid, opens the New menu', async () => {
    const user = userEvent.setup();
    renderEditablePage();
    const grid = await screen.findByRole('grid', { name: 'Week view calendar' });
    const add = await screen.findByTestId('calendar-week-add-event');
    expect(add).toHaveAccessibleName('Add event');
    expect(add.className).toContain('border-primary-outline');
    expect(grid.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(add);
    expect(mockOpenAddMenu).toHaveBeenCalledWith({ entry: 'list_button' });
    expect(screen.queryByRole('dialog', { name: 'New event' })).not.toBeInTheDocument();
  });

  it('Day with events: outline, after the last event, opens the New menu', async () => {
    const user = userEvent.setup();
    renderEditablePage();
    await screen.findByRole('grid', { name: 'Week view calendar' });
    await user.click(screen.getByRole('tab', { name: 'Day' }));
    const add = await screen.findByTestId('calendar-day-add-event');
    expect(add.className).toContain('border-primary-outline');
    const rows = within(screen.getByTestId('day-view')).getAllByTestId('day-event');
    expect(rows[rows.length - 1].compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(add);
    expect(mockOpenAddMenu).toHaveBeenCalledWith({ entry: 'list_button' });
    expect(screen.queryByRole('dialog', { name: 'New event' })).not.toBeInTheDocument();
  });

  it("empty Week / empty Day: the empty state's CTA opens the New menu (entry 'empty_state')", async () => {
    const user = userEvent.setup();
    mockGetEvents.mockResolvedValue([]);
    renderEditablePage();
    expect(await screen.findByText('No events this week')).toBeInTheDocument();
    const cta = screen
      .getAllByRole('button', { name: 'Add event' })
      .filter((b) => !b.closest('header'));
    expect(cta).toHaveLength(1);
    await user.click(cta[0]);
    expect(mockOpenAddMenu).toHaveBeenLastCalledWith({ entry: 'empty_state' });

    await user.click(screen.getByRole('tab', { name: 'Day' }));
    expect(await screen.findByText('Nothing scheduled for this day')).toBeInTheDocument();
    mockOpenAddMenu.mockClear();
    await user.click(
      within(screen.getByTestId('day-view')).getByRole('button', { name: 'Add event' })
    );
    expect(mockOpenAddMenu).toHaveBeenCalledWith({ entry: 'empty_state' });
    expect(screen.queryByRole('dialog', { name: 'New event' })).not.toBeInTheDocument();
  });

  it('Month: no in-page add (with events, and on an empty month)', async () => {
    const user = userEvent.setup();
    renderEditablePage();
    await screen.findByRole('grid', { name: 'Week view calendar' });
    await user.click(screen.getByRole('tab', { name: 'Month' }));
    await screen.findByRole('grid', { name: 'Month view calendar' });
    expect(screen.queryByTestId('calendar-week-add-event')).not.toBeInTheDocument();
    expect(screen.queryByTestId('calendar-day-add-event')).not.toBeInTheDocument();
    mockGetEvents.mockResolvedValue([]);
    await user.click(screen.getByRole('button', { name: 'Next month' }));
    expect(await screen.findByText('No events this month')).toBeInTheDocument();
    // Only the masthead's two renderings remain.
    expect(screen.getAllByRole('button', { name: 'Add event' })).toHaveLength(2);
  });

  it('a read-only member: none', async () => {
    mockGetMembersCircleDetail.mockResolvedValue({ ...MEMBERS_DETAIL, can_edit: false });
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });
    expect(screen.queryByTestId('calendar-week-add-event')).not.toBeInTheDocument();
  });
});

// Owner follow-up 2026-11-10: below lg the page is never scrolled by itself
// (opening Week, Day -> Week and week changes used to jump it to the lead-in
// hour). A compact "Now" control in the week toolbar does that jump instead,
// only while the visible week contains today. lg+ hides it (CSS) — there the
// grid's own box opens on the lead-in.
describe('CalendarPage — week "Now" control (below lg)', () => {
  /** Phone width: the lg query (and reduced motion) answer false. */
  function phoneViewport(): void {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
      }))
    );
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opening Week, Day -> Week and next/previous week never call window.scrollTo', async () => {
    phoneViewport();
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const user = userEvent.setup();
    renderPage();
    // Below lg the page opens on Day (owner 2026-11-10); the page must not move either way.
    await screen.findByRole('tab', { name: 'Day', selected: true });
    await user.click(screen.getByRole('tab', { name: 'Week' }));
    await screen.findByRole('grid', { name: 'Week view calendar' });
    await user.click(screen.getByRole('tab', { name: 'Day' }));
    await user.click(screen.getByRole('tab', { name: 'Week' }));
    await screen.findByRole('grid', { name: 'Week view calendar' });
    await user.click(screen.getByRole('button', { name: 'Next week' }));
    expect(await screen.findByRole('heading', { name: 'Jun 14 – Jun 20, 2026' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Previous week' }));
    expect(await screen.findByRole('heading', { name: 'Jun 7 – Jun 13, 2026' })).toBeInTheDocument();
    await screen.findByRole('grid', { name: 'Week view calendar' });
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('"Now" is a named, lg-hidden button; tapping it scrolls the page once and fires calendar_jump_to_now', async () => {
    phoneViewport();
    const { Analytics } = await import('@/lib/analytics');
    const track = vi.spyOn(Analytics, 'calendarJumpToNow').mockImplementation(() => {});
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('tab', { name: 'Week' }));
    await screen.findByRole('grid', { name: 'Week view calendar' });
    const now = screen.getByRole('button', { name: 'Now' });
    expect(now).toHaveClass('lg:hidden', 'min-h-[44px]');
    expect(scrollTo).not.toHaveBeenCalled();
    await user.click(now);
    expect(scrollTo).toHaveBeenCalledTimes(1);
    // jsdom has no layout (all rects 0, no sticky top): the offset is the bare
    // lead-in — 10:30 AM in Chicago -> (10.5 - 1) * 80. The full arithmetic
    // with a real head/grid offset is pinned in WeekView.test.tsx.
    expect(scrollTo).toHaveBeenCalledWith({ top: 9.5 * 80, behavior: 'smooth' });
    expect(track).toHaveBeenCalledTimes(1);
  });

  it('"Now" shows only while the visible week holds today, and never in Day or Month', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });
    expect(screen.getByRole('button', { name: 'Now' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next week' }));
    expect(await screen.findByRole('heading', { name: 'Jun 14 – Jun 20, 2026' })).toBeInTheDocument();
    await screen.findByRole('grid', { name: 'Week view calendar' });
    expect(screen.queryByRole('button', { name: 'Now' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Today' }));
    expect(await screen.findByRole('button', { name: 'Now' })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Month' }));
    await screen.findByRole('grid', { name: /month/i });
    expect(screen.queryByRole('button', { name: 'Now' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Day' }));
    expect(screen.queryByRole('button', { name: 'Now' })).not.toBeInTheDocument();
  });
});

// 1.4.6 scroll rule: the page header scrolls away, ONE slim bar stays pinned under the app header.
// Web has no text-size setting (browser zoom narrows the viewport), so the large-text Agenda of mobile
// has no web twin and is not tested here. jsdom has no layout: these pin structure and wiring.
describe('CalendarPage — pinned slim bar (1.4.6)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('POSITIVE: the bar is sticky under the 60px app header and holds the view tabs, arrows and Today', async () => {
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });
    const bar = screen.getByTestId('calendar-slim-bar');
    expect(bar.className.split(/\s+/)).toEqual(expect.arrayContaining(['sticky', 'top-[60px]']));
    expect(within(bar).getByRole('tab', { name: 'Day' })).toBeInTheDocument();
    expect(within(bar).getByRole('tab', { name: 'Month' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Today' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Previous week' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Next week' })).toBeInTheDocument();
  });

  it('NEGATIVE: the subtitle and the Replay page tips scroll away: neither is inside the pinned bar', async () => {
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });
    const bar = screen.getByTestId('calendar-slim-bar');
    expect(within(bar).queryByTestId('page-subtitle')).toBeNull();
    expect(within(bar).queryByRole('button', { name: /replay/i })).toBeNull();
    expect(bar.contains(screen.getByTestId('page-subtitle'))).toBe(false);
  });

  it('POSITIVE: Month carries the same bar with its own arrows', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('tab', { name: 'Month' }));
    const bar = screen.getByTestId('calendar-slim-bar');
    expect(within(bar).getByRole('button', { name: 'Previous month' })).toBeInTheDocument();
  });

  it('POSITIVE: Day carries the bar with prev / next day and Today; the hero draws no second set', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('tab', { name: 'Day' }));
    const day = await screen.findByTestId('day-view');
    const bar = screen.getByTestId('calendar-slim-bar');
    expect(within(bar).getByRole('button', { name: 'Previous day' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Next day' })).toBeInTheDocument();
    // NEGATIVE half: exactly one Today and one Next day on the whole page.
    expect(screen.getAllByRole('button', { name: 'Today' })).toHaveLength(1);
    expect(within(day).queryByRole('button', { name: 'Next day' })).toBeNull();
    expect(within(day).queryByRole('button', { name: 'Today' })).toBeNull();
  });

  it('POSITIVE: Next day in the bar moves Day to tomorrow', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('tab', { name: 'Day' }));
    await screen.findByTestId('day-view');
    await user.click(screen.getByRole('button', { name: 'Next day' }));
    await waitFor(() =>
      expect(screen.getByTestId('day-view-title')).toHaveTextContent('Tomorrow, Saturday')
    );
  });

  it('POSITIVE: the bar publishes its height as --cal-bar-h so the Week head pins below it', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 57, width: 300, height: 57, toJSON: () => ({}),
    } as DOMRect);
    renderPage();
    await screen.findByRole('grid', { name: 'Week view calendar' });
    const body = screen.getByTestId('calendar-slim-bar').parentElement as HTMLElement;
    expect(body.style.getPropertyValue('--cal-bar-h')).toBe('57px');
  });
});
