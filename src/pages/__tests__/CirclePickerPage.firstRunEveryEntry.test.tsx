import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@/i18n';
import CirclePickerPage from '@/pages/CirclePickerPage';
import { ToastProvider } from '@/components/ui';
import { createCircle, getCircles, type Circle } from '@/api/circles';
import { getPendingInvites, type PendingInvite } from '@/api/invites';
import {
  clearFirstRun,
  peekFirstRunDraft,
  setFirstRunDraft,
  setFirstRunItem,
  updateFirstRunDraft,
} from '@/lib/firstRunDraft';
import { clearPendingInviteCode, setPendingInviteCode } from '@/lib/pendingInviteCode';
import { apiClient } from '@/lib/api';
import { resetFirstCircleCreateForTests } from '@/lib/firstRunCreate';
import {
  TERMS_ASK_PENDING_KEY,
  forgetNewAccountAskMemoryForTests,
  resetNewAccountAskForTests,
  setNewAccountAsk,
} from '@/lib/newAccountAsk';
import { clearEmailPreferences } from '@/lib/emailPreferencesSync';
import { isEuropeanBrowser } from '@/lib/marketingRegion';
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
            <Route path="/invites" element={<div data-testid="invites-page" />} />
            <Route path="/invite/:code" element={<div data-testid="invite-landing" />} />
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
    clearPendingInviteCode();
    resetFirstCircleCreateForTests();
    clearEmailPreferences();
    localStorage.clear();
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
    const forMe = await screen.findByTestId('fr-who-self');
    // Watching BEFORE the click: the list can refetch to one circle before the click even resolves.
    let opened = false;
    const watcher = new MutationObserver(() => {
      if (createHeading()) opened = true;
    });
    watcher.observe(document.body, { childList: true, subtree: true });
    await user.click(forMe);
    await user.click(await screen.findByTestId('fr-dob-skip'));
    // 1.4.6: need, then Skip for now.
    await user.click(await screen.findByTestId('fr-need-task'));
    await user.click(await screen.findByTestId('fr-item-skip'));
    // The moment refetches the list (now one circle) while it holds, then the payoff, then Today.
    await user.click(await screen.findByTestId('first-run-payoff-continue', {}, { timeout: 5000 }));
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
    await user.click(await screen.findByTestId('fr-who-self'));
    await user.click(await screen.findByTestId('fr-dob-skip'));
    await user.click(await screen.findByTestId('fr-need-task'));
    await user.click(await screen.findByTestId('fr-item-skip'));
    expect(await screen.findByTestId('first-run-circle-moment')).toBeInTheDocument();
    await waitFor(() => expect(createCircle).toHaveBeenCalledTimes(1));
  });

  describe('invitations on the warm first-run pages', () => {
    const startOwn = async () => {
      const user = userEvent.setup();
      vi.mocked(getPendingInvites).mockResolvedValue([invite]);
      renderPicker();
      await user.click(await screen.findByRole('button', { name: 'Start a care circle' }));
      await screen.findByTestId('first-run-who');
      return user;
    };

    it('POSITIVE: one banner, under the answers, in the app\'s own colours', async () => {
      await startOwn();
      const banners = screen.getAllByTestId('pending-invites-banner');
      expect(banners).toHaveLength(1);
      expect(banners[0].closest('.cc-warm-outside')).not.toBeNull();
      expect(
        screen.getByTestId('first-run-who').compareDocumentPosition(banners[0]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it('NEGATIVE: the later questions carry no banner over their headings', async () => {
      const user = await startOwn();
      await user.click(screen.getByTestId('fr-who-self'));
      await user.click(await screen.findByTestId('fr-dob-skip'));
      await screen.findByTestId('fr-need-task');
      expect(screen.queryByTestId('pending-invites-banner')).not.toBeInTheDocument();
    });
  });

  describe('account created from the login page', () => {
    beforeEach(() => setNewAccountAsk({ userId: 'user-1', provider: 'apple' }));

    it('P3 NEGATIVE: no usage-data box and no marketing box (owner removed them), in or outside Europe', async () => {
      vi.mocked(isEuropeanBrowser).mockReturnValue(true);
      renderPicker();
      await screen.findByTestId('first-run-consents');
      expect(screen.queryByRole('checkbox', { name: /usage|analytics/i })).not.toBeInTheDocument();
      expect(screen.queryByTestId('marketing-consent')).not.toBeInTheDocument();
    });

    it('P2 POSITIVE: the 18+/Terms box is asked, unticked; ticked, the answer is recorded (accept-terms) before the question moves on', async () => {
      const user = userEvent.setup();
      vi.mocked(apiClient.post).mockResolvedValue({ success: true } as never);
      renderPicker();
      const terms = (await screen.findByTestId('fr-terms-box')).querySelector('input')!;
      expect(terms).not.toBeChecked();
      expect(screen.queryByTestId('fr-health-box')).not.toBeInTheDocument();
      await user.click(terms);
      await user.click(screen.getByTestId('fr-who-parent'));
      await waitFor(() => expect(screen.getByTestId('fr-name-input')).toBeInTheDocument());
      expect(apiClient.post).toHaveBeenCalledWith('/auth/accept-terms', {});
    });

    it('P2 NEGATIVE: unticked, picking a row stores nothing, records nothing and keeps the page with the error', async () => {
      const user = userEvent.setup();
      renderPicker();
      await screen.findByTestId('fr-terms-box');
      await user.click(screen.getByTestId('fr-who-parent'));
      expect(await screen.findByTestId('signup-consent-error')).toBeInTheDocument();
      expect(screen.getByTestId('first-run-who')).toBeInTheDocument();
      expect(peekFirstRunDraft()).toBeNull();
      expect(apiClient.post).not.toHaveBeenCalledWith('/auth/accept-terms', expect.anything());
    });

    it('P2 POSITIVE (Europe): the health box is required too, and healthDataConsent: true is sent', async () => {
      const user = userEvent.setup();
      vi.mocked(isEuropeanBrowser).mockReturnValue(true);
      vi.mocked(apiClient.post).mockResolvedValue({ success: true } as never);
      renderPicker();
      const terms = (await screen.findByTestId('fr-terms-box')).querySelector('input')!;
      const health = screen.getByTestId('fr-health-box').querySelector('input')!;
      await user.click(terms);
      await user.click(screen.getByTestId('fr-who-self'));
      expect(await screen.findByTestId('signup-consent-error')).toBeInTheDocument();
      expect(apiClient.post).not.toHaveBeenCalledWith('/auth/accept-terms', expect.anything());
      await user.click(health);
      await user.click(screen.getByTestId('fr-who-self'));
      await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/auth/accept-terms', { healthDataConsent: true }));
    });

    it('POSITIVE (closed tab): the next visit, memory gone, still asks the boxes; ticked and recorded, the ask is cleared', async () => {
      const user = userEvent.setup();
      forgetNewAccountAskMemoryForTests();
      vi.mocked(apiClient.post).mockResolvedValue({ success: true } as never);
      renderPicker();
      const terms = (await screen.findByTestId('fr-terms-box')).querySelector('input')!;
      await user.click(terms);
      await user.click(screen.getByTestId('fr-who-parent'));
      await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/auth/accept-terms', {}));
      expect(localStorage.getItem(TERMS_ASK_PENDING_KEY)).toBeNull();
    });

    it('NEGATIVE (closed tab): failing to record keeps the ask stored for the next visit', async () => {
      const user = userEvent.setup();
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.mocked(apiClient.post).mockRejectedValue(new Error('offline'));
      renderPicker();
      const terms = (await screen.findByTestId('fr-terms-box')).querySelector('input')!;
      await user.click(terms);
      await user.click(screen.getByTestId('fr-who-parent'));
      await vi.advanceTimersByTimeAsync(2000);
      expect(await screen.findByTestId('signup-consent-error')).toBeInTheDocument();
      expect(localStorage.getItem(TERMS_ASK_PENDING_KEY)).toBe('user-1:apple');
      vi.useRealTimers();
    });

    it('NEGATIVE (sign-out): local teardown clears the stored ask', async () => {
      await useAuthStore.getState().signOut().catch(() => {});
      expect(localStorage.getItem(TERMS_ASK_PENDING_KEY)).toBeNull();
    });

    it('Fable NEGATIVE: the invite-code door does nothing until the boxes are ticked; POSITIVE ticked, it opens', async () => {
      const user = userEvent.setup();
      vi.mocked(apiClient.post).mockResolvedValue({ success: true } as never);
      renderPicker();
      await screen.findByTestId('fr-terms-box');
      await user.click(screen.getByTestId('first-run-invite-code'));
      expect(await screen.findByTestId('signup-consent-error')).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(apiClient.post).not.toHaveBeenCalledWith('/auth/accept-terms', expect.anything());
      await user.click(screen.getByTestId('fr-terms-box').querySelector('input')!);
      await user.click(screen.getByTestId('first-run-invite-code'));
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
      expect(apiClient.post).toHaveBeenCalledWith('/auth/accept-terms', {});
    });

    it('Fable NEGATIVE: with an invitation waiting, nothing redirects around the boxes; the banner sits behind them', async () => {
      const user = userEvent.setup();
      vi.mocked(getPendingInvites).mockResolvedValue([invite]);
      vi.mocked(apiClient.post).mockResolvedValue({ success: true } as never);
      renderPicker();
      // The first run with the boxes, not the invitations list or the empty state.
      await screen.findByTestId('fr-terms-box');
      const banner = await screen.findByTestId('pending-invites-banner');
      expect(screen.getAllByTestId('pending-invites-banner')).toHaveLength(1);
      await user.click(banner);
      expect(await screen.findByTestId('signup-consent-error')).toBeInTheDocument();
      expect(screen.queryByTestId('invites-page')).not.toBeInTheDocument();
      // POSITIVE: ticked, the invitations open.
      await user.click(screen.getByTestId('fr-terms-box').querySelector('input')!);
      await user.click(screen.getByTestId('pending-invites-banner'));
      expect(await screen.findByTestId('invites-page')).toBeInTheDocument();
    });

    it('Fable NEGATIVE: a code parked by an invite link waits behind the boxes; POSITIVE ticked, the door goes back to it', async () => {
      const user = userEvent.setup();
      setPendingInviteCode('ABC234');
      vi.mocked(apiClient.post).mockResolvedValue({ success: true } as never);
      renderPicker();
      await screen.findByTestId('fr-terms-box');
      expect(screen.queryByTestId('invite-landing')).not.toBeInTheDocument();
      await user.click(screen.getByTestId('fr-terms-box').querySelector('input')!);
      await user.click(screen.getByTestId('first-run-invite-code'));
      expect(await screen.findByTestId('invite-landing')).toBeInTheDocument();
    });

    it('Fable NEGATIVE: answers already complete (a draft) never make a circle before the boxes; the boxes come first', async () => {
      setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
      updateFirstRunDraft({ need: 'task' });
      setFirstRunItem(null); // Skip for now: the draft is complete
      renderPicker();
      await screen.findByTestId('fr-terms-box');
      expect(screen.getByTestId('first-run-who')).toBeInTheDocument();
      await new Promise((r) => setTimeout(r, 50));
      expect(createCircle).not.toHaveBeenCalled();
    });

    it('NEGATIVE: another account in the same page never sees the boxes', async () => {
      setNewAccountAsk({ userId: 'someone-else', provider: 'apple' });
      renderPicker();
      await screen.findByTestId('first-run-who');
      expect(screen.queryByTestId('first-run-consents')).not.toBeInTheDocument();
    });
  });
});
