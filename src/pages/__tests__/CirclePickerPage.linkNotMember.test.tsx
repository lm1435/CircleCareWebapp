import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { ReactElement } from 'react';
import '@/i18n';
import CirclePickerPage from '@/pages/CirclePickerPage';
import { getCircles, type Circle } from '@/api/circles';
import { Analytics } from '@/lib/analytics';

vi.mock('@/api/circles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/circles')>();
  return { ...actual, getCircles: vi.fn() };
});
vi.mock('@/api/activityFeed', () => ({
  getActivityFeed: vi.fn().mockResolvedValue({ activities: [], hasMore: false }),
}));
vi.mock('@/api/medicationConfirmations', () => ({
  getMedicationTodaySummary: vi.fn().mockResolvedValue({
    total_today: 0,
    taken: 0,
    overdue: 0,
    not_marked_today: 0,
    not_marked_yesterday: 0,
    not_marked_total: 0,
    next_due: null,
    next_due_medication: null,
    timezone: 'America/New_York',
  }),
}));
vi.mock('@/lib/onboardingAnalytics', () => ({ trackCirclesLoaded: vi.fn() }));

const mockGetCircles = vi.mocked(getCircles);
const NOTICE = "That link is for a circle this account isn't in. Sign in with the account that got the email.";

function makeCircle(id: string): Circle {
  return {
    id,
    name: `Circle ${id}`,
    recipient_name: 'Rose',
    recipient_photo_url: null,
    role: 'owner',
    is_care_recipient: false,
    member_count: 2,
    created_at: '2026-01-01T00:00:00Z',
    access_level: 'full',
    is_premium_circle: true,
    can_edit: true,
    view_only: false,
    read_only: false,
  };
}

function StateProbe(): ReactElement {
  const loc = useLocation();
  return <div data-testid="state">{JSON.stringify(loc.state)}</div>;
}

function renderAt(state: unknown): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
      <MemoryRouter initialEntries={[{ pathname: '/circles', state }]}>
        <Routes>
          <Route
            path="/circles"
            element={
              <>
                <CirclePickerPage />
                <StateProbe />
              </>
            }
          />
          <Route path="/circles/:circleId" element={<div data-testid="overview-page" />} />
        </Routes>
      </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>
  );
}

describe('CirclePickerPage — link to a circle this account is not in', () => {
  let spy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.clearAllMocks();
    spy = vi.spyOn(Analytics, 'circleLinkNotMember').mockImplementation(() => undefined);
  });
  afterEach(() => spy.mockRestore());

  it('POSITIVE: shows the notice, fires the event once, removes the state from history', async () => {
    mockGetCircles.mockResolvedValue([makeCircle('a'), makeCircle('b')]);
    renderAt({ circleLinkNotMember: 'email_link' });
    expect(await screen.findByRole('status')).toHaveTextContent(NOTICE);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ source: 'email_link' });
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('null'));
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('POSITIVE: a lone circle does not auto-skip past the notice', async () => {
    mockGetCircles.mockResolvedValue([makeCircle('a')]);
    renderAt({ circleLinkNotMember: 'deep_link' });
    expect(await screen.findByRole('status')).toHaveTextContent(NOTICE);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('overview-page')).not.toBeInTheDocument();
  });

  it('POSITIVE: Close removes the notice and it stays gone', async () => {
    mockGetCircles.mockResolvedValue([makeCircle('a'), makeCircle('b')]);
    renderAt({ circleLinkNotMember: 'deep_link' });
    await userEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: a plain visit to the list shows no notice and fires nothing', async () => {
    mockGetCircles.mockResolvedValue([makeCircle('a'), makeCircle('b')]);
    renderAt(null);
    await screen.findByText('Circle a');
    expect(screen.queryByTestId('circle-link-not-member')).not.toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });

  it('NEGATIVE: an unknown state value shows no notice', async () => {
    mockGetCircles.mockResolvedValue([makeCircle('a'), makeCircle('b')]);
    renderAt({ circleLinkNotMember: 'something_else' });
    await screen.findByText('Circle a');
    expect(screen.queryByTestId('circle-link-not-member')).not.toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });
});
