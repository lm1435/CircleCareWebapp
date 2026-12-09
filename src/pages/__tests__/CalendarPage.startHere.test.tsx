// 1.4.6: the Calendar's circle-wide "Start here" block. Judged by GET /events/presence (a wide window,
// no rows), not by the week/month on screen. Positive and negative cases, plus the analytics it fires.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@/i18n';
import CalendarPage from '../CalendarPage';
import { ToastProvider } from '@/components/ui';
import { AddMenuContext } from '@/components/layout/AddMenuContext';
import { getCircleDetail, getEvents, getEventsPresence } from '@/api/calendarEvents';
import { Analytics } from '@/lib/analytics';
import { getAsNeededSummaries, getCircleAsNeededDoses } from '@/api/medicationAsNeeded';

vi.mock('@/api/calendarEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/calendarEvents')>()),
  getEvents: vi.fn(),
  getEventsPresence: vi.fn(),
  getCircleDetail: vi.fn(),
}));
vi.mock('@/api/medicationAsNeeded', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/medicationAsNeeded')>()),
  getAsNeededSummaries: vi.fn(),
  getCircleAsNeededDoses: vi.fn(),
}));
vi.mock('@/api/circleMembers', () => ({ getCircleDetail: vi.fn() }));
vi.mock('@/api/circles', () => ({ getCircles: vi.fn() }));
vi.mock('@/api/emergencyInfo', () => ({ getEmergencyInfo: vi.fn().mockResolvedValue(null) }));
vi.mock('@/lib/analytics', () => ({
  Analytics: {
    startHereViewed: vi.fn(),
    startHereActionTapped: vi.fn(),
    calendarViewed: vi.fn(),
    navSelected: vi.fn(),
  },
}));
vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
  timeZone: 'America/New_York',
} as Intl.ResolvedDateTimeFormatOptions);

import { getCircleDetail as getMembersCircleDetail } from '@/api/circleMembers';

const TZ = 'America/Chicago';
const CIRCLE = {
  id: 'circle-1', name: "Mom's Care", recipient_name: 'Mom', care_recipient_timezone: TZ,
  can_edit: false, view_only: false,
};
const DETAIL = {
  ...CIRCLE, recipient_photo_url: null, recipient_dob: null, recipient_conditions: null, owner_id: 'u1',
  created_at: '2026-01-01T00:00:00Z', is_self_care: false, members: [], access_level: 'view' as const,
  is_premium_circle: false,
};
const openAddMenu = vi.fn();

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AddMenuContext.Provider value={{ openAddMenu }}>
          <MemoryRouter initialEntries={['/circles/circle-1/calendar']}>
            <Routes>
              <Route path="/circles/:circleId/calendar" element={<CalendarPage />} />
            </Routes>
          </MemoryRouter>
        </AddMenuContext.Provider>
      </ToastProvider>
    </QueryClientProvider>
  );
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-06-12T15:30:00Z'));
});
afterAll(() => vi.useRealTimers());
beforeEach(() => {
  vi.mocked(getCircleDetail).mockResolvedValue(CIRCLE as never);
  vi.mocked(getMembersCircleDetail).mockResolvedValue({ ...DETAIL, can_edit: true } as never);
  vi.mocked(getEvents).mockResolvedValue([]);
  vi.mocked(getEventsPresence).mockReset();
  vi.mocked(getAsNeededSummaries).mockResolvedValue({});
  vi.mocked(getCircleAsNeededDoses).mockResolvedValue({ doses: [], hasMore: false });
  vi.mocked(Analytics.startHereViewed).mockClear();
  vi.mocked(Analytics.startHereActionTapped).mockClear();
  openAddMenu.mockClear();
  Element.prototype.scrollIntoView = vi.fn();
});

describe('Calendar Start here (circle-wide)', () => {
  it('positive: nothing anywhere in the circle shows the block with ONE button, and the title Add is hidden', async () => {
    vi.mocked(getEventsPresence).mockResolvedValue({ medication: false, appointment: false, task: false });
    renderPage();
    const block = await screen.findByTestId('calendar-start-here');
    expect(block).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Add event' })).toHaveLength(1);
    expect(Analytics.startHereViewed).toHaveBeenCalledWith('calendar', false);
    await userEvent.setup().click(screen.getByTestId('calendar-empty-add'));
    expect(Analytics.startHereActionTapped).toHaveBeenCalledWith('calendar');
    expect(openAddMenu).toHaveBeenCalled();
  });

  it('negative: an event OUTSIDE the visible week still means the circle is not empty (no block)', async () => {
    vi.mocked(getEventsPresence).mockResolvedValue({ medication: false, appointment: true, task: false });
    renderPage();
    await waitFor(() => expect(getEventsPresence).toHaveBeenCalled());
    expect(await screen.findByText('No events this week')).toBeInTheDocument();
    expect(screen.queryByTestId('calendar-start-here')).not.toBeInTheDocument();
    expect(Analytics.startHereViewed).not.toHaveBeenCalled();
  });

  it('negative: rows on screen hide the block even when presence counts nothing (a deleted medication past day)', async () => {
    vi.mocked(getEventsPresence).mockResolvedValue({ medication: false, appointment: false, task: false });
    vi.mocked(getEvents).mockResolvedValue([
      {
        id: 'med-1', circle_id: 'circle-1', event_type: 'medication', title: 'Metformin',
        scheduled_date: '2026-06-11', scheduled_time: '08:00:00', is_deleted: true,
      },
    ] as never);
    renderPage();
    await waitFor(() => expect(getEventsPresence).toHaveBeenCalled());
    expect((await screen.findAllByText(/Metformin/)).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('calendar-start-here')).not.toBeInTheDocument();
    expect(Analytics.startHereViewed).not.toHaveBeenCalled();
  });

  it('negative: a failed presence read never shows the block', async () => {
    vi.mocked(getEventsPresence).mockRejectedValue({ success: false, error: { code: 'SERVER_ERROR' } });
    renderPage();
    await screen.findByText('No events this week');
    expect(screen.queryByTestId('calendar-start-here')).not.toBeInTheDocument();
  });

  it('negative: the presence window is wide (not the visible week) and the view-only member gets no button', async () => {
    vi.mocked(getMembersCircleDetail).mockResolvedValue({ ...DETAIL, can_edit: false } as never);
    vi.mocked(getEventsPresence).mockResolvedValue({ medication: false, appointment: false, task: false });
    renderPage();
    await screen.findByTestId('calendar-start-here');
    expect(screen.queryByTestId('calendar-empty-add')).not.toBeInTheDocument();
    const [, params] = vi.mocked(getEventsPresence).mock.calls[0]!;
    expect(params).toEqual({ start_date: '2025-12-14', end_date: '2026-12-09' });
    expect(Analytics.startHereViewed).toHaveBeenCalledWith('calendar', true);
  });

  // As-needed (PRN) medications are not in GET /events, so presence is all-false for a PRN-only circle.
  const NOTHING = { medication: false, appointment: false, task: false };
  const PRN_SUMMARY = { 'prn-1': { last_dose: null } };

  it('positive: a PRN-only circle with a logged dose shows the as-needed marker and NOT Start here', async () => {
    vi.mocked(getEventsPresence).mockResolvedValue(NOTHING);
    vi.mocked(getAsNeededSummaries).mockResolvedValue(PRN_SUMMARY as never);
    vi.mocked(getCircleAsNeededDoses).mockResolvedValue({
      doses: [
        {
          id: 'd1', event_id: 'prn-1', circle_id: 'circle-1', given_at: '2026-06-12T15:00:00Z',
          given_by: 'u1', note: null, client_request_id: 'c1', created_at: '2026-06-12T15:00:00Z',
          removed_at: null, removed_by: null,
          event: { id: 'prn-1', title: 'Ibuprofen', medication_name: 'Ibuprofen', medication_dosage: null },
        },
      ],
      hasMore: false,
    } as never);
    renderPage();
    expect((await screen.findAllByText(/Ibuprofen/)).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('calendar-start-here')).not.toBeInTheDocument();
    expect(Analytics.startHereViewed).not.toHaveBeenCalled();
  });

  it('positive: a PRN-only circle with NO doses in the window is still not empty (no Start here)', async () => {
    vi.mocked(getEventsPresence).mockResolvedValue(NOTHING);
    vi.mocked(getAsNeededSummaries).mockResolvedValue(PRN_SUMMARY as never);
    renderPage();
    await waitFor(() => expect(getAsNeededSummaries).toHaveBeenCalled());
    expect(await screen.findByText('No events this week')).toBeInTheDocument();
    expect(screen.queryByTestId('calendar-start-here')).not.toBeInTheDocument();
    expect(Analytics.startHereViewed).not.toHaveBeenCalled();
  });

  it('positive: a view-only member of a PRN-only circle gets the same result (no Start here)', async () => {
    vi.mocked(getMembersCircleDetail).mockResolvedValue({ ...DETAIL, can_edit: false } as never);
    vi.mocked(getEventsPresence).mockResolvedValue(NOTHING);
    vi.mocked(getAsNeededSummaries).mockResolvedValue(PRN_SUMMARY as never);
    renderPage();
    expect(await screen.findByText('No events this week')).toBeInTheDocument();
    expect(screen.queryByTestId('calendar-start-here')).not.toBeInTheDocument();
  });

  it('negative: only a DELETED as-needed medication (summary lists active ones only) is still empty: Start here', async () => {
    vi.mocked(getEventsPresence).mockResolvedValue(NOTHING);
    vi.mocked(getAsNeededSummaries).mockResolvedValue({});
    renderPage();
    expect(await screen.findByTestId('calendar-start-here')).toBeInTheDocument();
  });

  it('negative: a failed or pending as-needed summary read never shows Start here', async () => {
    vi.mocked(getEventsPresence).mockResolvedValue(NOTHING);
    vi.mocked(getAsNeededSummaries).mockRejectedValue({ success: false, error: { code: 'SERVER_ERROR' } });
    renderPage();
    await screen.findByText('No events this week');
    expect(screen.queryByTestId('calendar-start-here')).not.toBeInTheDocument();
  });

  it('negative: a circle with a scheduled medication is unaffected by an empty as-needed summary', async () => {
    vi.mocked(getEventsPresence).mockResolvedValue({ medication: true, appointment: false, task: false });
    vi.mocked(getAsNeededSummaries).mockResolvedValue({});
    renderPage();
    expect(await screen.findByText('No events this week')).toBeInTheDocument();
    expect(screen.queryByTestId('calendar-start-here')).not.toBeInTheDocument();
  });
});
