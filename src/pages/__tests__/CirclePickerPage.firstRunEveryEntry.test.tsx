import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@/i18n';
import CirclePickerPage from '@/pages/CirclePickerPage';
import { ToastProvider } from '@/components/ui';
import { createCircle, getCircles, type Circle } from '@/api/circles';
import { getPendingInvites, type PendingInvite } from '@/api/invites';
import { clearFirstRun } from '@/lib/firstRunDraft';
import { resetFirstCircleCreateForTests } from '@/lib/firstRunCreate';
import { resetNewAccountAskForTests, setNewAccountAsk } from '@/lib/newAccountAsk';
import { clearEmailPreferences } from '@/lib/emailPreferencesSync';
import { __resetAnalyticsConsentCache, getAnalyticsConsentState } from '@/lib/analyticsConsent';
import { isEuropeanBrowser } from '@/lib/marketingRegion';
import { putEmailPreferences } from '@/api/users';
import { useAuthStore } from '@/store/authStore';
import { Analytics } from '@/lib/analytics';

// 1.4.6: signed in with no circle and no invite = the first run, from every entry. Create circle is for a
// second circle only. Mobile twin: __tests__/firstRunV2/signedInFirstRun.test.tsx.

vi.mock('@/api/circles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/circles')>();
  return { ...actual, getCircles: vi.fn(), createCircle: vi.fn() };
});
vi.mock('@/api/invites', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/invites')>();
  return { ...actual, getPendingInvites: vi.fn() };
});
vi.mock('@/api/users', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/users')>();
  return { ...actual, putEmailPreferences: vi.fn().mockResolvedValue({ success: true }) };
});
vi.mock('@/lib/marketingRegion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/marketingRegion')>();
  return { ...actual, isEuropeanBrowser: vi.fn(() => false) };
});
vi.mock('@/lib/onboardingAnalytics', () => ({ trackCirclesLoaded: vi.fn(), trackOnboardingCompleted: vi.fn() }));

const invite = {
  id: 'inv-1',
  member_type: 'caregiver',
  circle: { id: 'c9', name: "Todd's Circle", recipient_name: 'Todd' },
  invited_by: { email: 'luis@example.com', first_name: 'Luis', last_name: 'Meza' },
  created_at: '2026-08-02T00:00:00Z',
  expires_at: '2026-08-09T00:00:00Z',
} as PendingInvite;

const circle = (id: string): Circle =>
  ({
    id,
    name: id,
    recipient_name: id,
    recipient_photo_url: null,
    role: 'owner',
    is_care_recipient: false,
    member_count: 1,
    created_at: '2026-01-01T00:00:00Z',
    access_level: 'full',
    is_premium_circle: true,
    can_edit: true,
    view_only: false,
    read_only: false,
  }) as unknown as Circle;

function renderPicker(state: unknown = null): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[{ pathname: '/circles', state }]}>
          <Routes>
            <Route path="/circles" element={<CirclePickerPage />} />
            <Route path="/circles/:circleId" element={<div data-testid="overview-page" />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>
  );
}

const openCreate = { fromSwitcher: true, openCreate: true };
const createHeading = () => screen.queryByRole('heading', { name: 'New care circle' });

describe('signed in with no circle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearFirstRun();
    resetNewAccountAskForTests();
    resetFirstCircleCreateForTests();
    clearEmailPreferences();
    localStorage.clear();
    __resetAnalyticsConsentCache();
    vi.mocked(getCircles).mockResolvedValue([]);
    vi.mocked(getPendingInvites).mockResolvedValue([]);
    vi.mocked(isEuropeanBrowser).mockReturnValue(false);
    useAuthStore.setState({
      user: { id: 'user-1', email: 'u@example.com', first_name: 'Maria' } as never,
      isAuthenticated: true,
    });
  });
  afterEach(() => useAuthStore.setState({ user: null, isAuthenticated: false }));

  it('an existing account with no circle lands on the question, reported as signed_in', async () => {
    const viewed = vi.spyOn(Analytics, 'firstRunRecipientViewed').mockImplementation(() => {});
    renderPicker();
    expect(await screen.findByTestId('first-run-who')).toBeInTheDocument();
    expect(viewed).toHaveBeenCalledWith('signed_in');
    expect(screen.queryByTestId('first-run-consents')).not.toBeInTheDocument();
    viewed.mockRestore();
  });

  it('NEGATIVE: leaving or deleting the only circle lands on the empty list, not the question', async () => {
    renderPicker({ fromSwitcher: true });
    expect(await screen.findByRole('button', { name: 'Start a care circle' })).toBeInTheDocument();
    expect(screen.queryByTestId('first-run-who')).not.toBeInTheDocument();
  });

  it('the new-circle email link gets the question, never the Create circle form', async () => {
    renderPicker(openCreate);
    expect(await screen.findByTestId('first-run-who')).toBeInTheDocument();
    expect(createHeading()).not.toBeInTheDocument();
  });

  it('NEGATIVE: the link carried through the first create never opens Create circle over it', async () => {
    const user = userEvent.setup();
    vi.mocked(createCircle).mockImplementation(async () => {
      vi.mocked(getCircles).mockResolvedValue([circle('new')]);
      return circle('new');
    });
    renderPicker(openCreate);
    const forMe = await screen.findByTestId('first-run-who-for-me');
    // Watching BEFORE the click: the list can refetch to one circle before the click even resolves.
    let opened = false;
    const watcher = new MutationObserver(() => {
      if (createHeading()) opened = true;
    });
    watcher.observe(document.body, { childList: true, subtree: true });
    await user.click(forMe);
    // The moment refetches the list (now one circle) while it holds, then hands over.
    expect(await screen.findByTestId('overview-page', {}, { timeout: 5000 })).toBeInTheDocument();
    watcher.disconnect();
    expect(vi.mocked(getCircles).mock.calls.length).toBeGreaterThan(1);
    expect(opened).toBe(false);
    expect(createHeading()).not.toBeInTheDocument();
  });

  it('NEGATIVE: the same link still opens Create circle for a second circle', async () => {
    vi.mocked(getCircles).mockResolvedValue([circle('a')]);
    renderPicker(openCreate);
    expect(await screen.findByRole('heading', { name: 'New care circle' })).toBeInTheDocument();
    expect(screen.queryByTestId('first-run-who')).not.toBeInTheDocument();
  });

  it('NEGATIVE: an account with circles is never asked', async () => {
    vi.mocked(getCircles).mockResolvedValue([circle('a'), circle('b')]);
    renderPicker();
    await screen.findByRole('button', { name: 'Create circle' });
    expect(screen.queryByTestId('first-run-who')).not.toBeInTheDocument();
  });

  it('is no dead end: Back leads to the empty list, invite code opens the join modal', async () => {
    const user = userEvent.setup();
    renderPicker();
    await user.click(await screen.findByTestId('first-run-invite-code'));
    expect(await screen.findByRole('heading', { name: 'Join a circle' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('button', { name: 'Start a care circle' })).toBeInTheDocument();
    expect(screen.queryByTestId('first-run-who')).not.toBeInTheDocument();
  });

  it('NEGATIVE: an invited person is not diverted; choosing to start their own circle still works', async () => {
    const user = userEvent.setup();
    vi.mocked(getPendingInvites).mockResolvedValue([invite]);
    vi.mocked(createCircle).mockResolvedValue(circle('new'));
    renderPicker(openCreate);
    expect(await screen.findByText('You have 1 pending invitation')).toBeInTheDocument();
    expect(screen.queryByTestId('first-run-who')).not.toBeInTheDocument();
    expect(createHeading()).not.toBeInTheDocument();
    expect(createCircle).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Start a care circle' }));
    await user.click(await screen.findByTestId('first-run-who-for-me'));
    expect(await screen.findByTestId('first-run-circle-moment')).toBeInTheDocument();
    await waitFor(() => expect(createCircle).toHaveBeenCalledTimes(1));
  });

  describe('account created from the login page', () => {
    beforeEach(() => setNewAccountAsk({ userId: 'user-1', provider: 'apple' }));

    it('is asked for usage data, unticked; ticking records the grant. No marketing box outside Europe', async () => {
      const user = userEvent.setup();
      renderPicker();
      const box = await screen.findByRole('checkbox', { name: /usage|analytics/i });
      expect(box).not.toBeChecked();
      expect(screen.queryByTestId('marketing-consent')).not.toBeInTheDocument();
      await user.click(box);
      expect(getAnalyticsConsentState()).toBe('granted');
    });

    it('in Europe also asks for marketing email, and saves only what is ticked', async () => {
      const user = userEvent.setup();
      vi.mocked(isEuropeanBrowser).mockReturnValue(true);
      const shown = vi.spyOn(Analytics, 'marketingConsentShown').mockImplementation(() => {});
      renderPicker();
      const box = (await screen.findByTestId('marketing-consent')).querySelector('input')!;
      expect(box).not.toBeChecked();
      expect(shown).toHaveBeenCalledWith('apple');
      expect(putEmailPreferences).not.toHaveBeenCalled();
      await user.click(box);
      await waitFor(() =>
        expect(putEmailPreferences).toHaveBeenCalledWith({ signup_region: 'europe', marketing_consent: true })
      );
      shown.mockRestore();
    });

    it('NEGATIVE: another account in the same page never sees the boxes', async () => {
      setNewAccountAsk({ userId: 'someone-else', provider: 'apple' });
      renderPicker();
      await screen.findByTestId('first-run-who');
      expect(screen.queryByTestId('first-run-consents')).not.toBeInTheDocument();
    });
  });
});
