import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@/i18n';
import CirclePickerPage, { WAIT_CAP_MS } from '@/pages/CirclePickerPage';
import { ToastProvider } from '@/components/ui';
import { createCircle, getCircles, type Circle } from '@/api/circles';
import { createEvent } from '@/api/calendarEvents';
import { getPendingInvites } from '@/api/invites';
import { getCurrentUser } from '@/api/users';
import {
  clearFirstRun,
  peekFirstRunDraft,
  setFirstRunDraft,
  setFirstRunItem,
  updateFirstRunDraft,
} from '@/lib/firstRunDraft';
import { DEFAULT_REMINDERS } from '@/lib/firstRunItem';
import { resetFirstCircleCreateForTests, resetFirstRunSendForTests } from '@/lib/firstRunCreate';
import { useAuthStore } from '@/store/authStore';
import { Analytics } from '@/lib/analytics';

// 1.4.6 picker: the existing-account drop (contract decision 6), the circle + item send after sign-in, and the
// signed-in wait that is never a blank page (commit-4 follow-up).

vi.mock('@/api/circles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/circles')>();
  return { ...actual, getCircles: vi.fn(), createCircle: vi.fn() };
});
vi.mock('@/api/calendarEvents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/calendarEvents')>();
  return { ...actual, createEvent: vi.fn() };
});
vi.mock('@/api/invites', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/invites')>();
  return { ...actual, getPendingInvites: vi.fn() };
});
vi.mock('@/api/users', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/users')>();
  return { ...actual, getCurrentUser: vi.fn() };
});
vi.mock('@/lib/onboardingAnalytics', () => ({ trackCirclesLoaded: vi.fn(), trackOnboardingCompleted: vi.fn() }));

const circle = (id: string): Circle =>
  ({
    id,
    name: id,
    recipient_name: id,
    role: 'owner',
    member_count: 1,
    created_at: '2026-01-01T00:00:00Z',
    access_level: 'full',
    is_premium_circle: true,
    can_edit: true,
    view_only: false,
    read_only: false,
  }) as unknown as Circle;

function renderPicker(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/circles']}>
          <Routes>
            <Route path="/circles" element={<CirclePickerPage />} />
            <Route path="/circles/:circleId" element={<div data-testid="overview-page" />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>
  );
}

function draftWithTask(): void {
  setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false, relationship: 'parent' });
  updateFirstRunDraft({ need: 'task' });
  setFirstRunItem({ type: 'task', title: 'Groceries', date: '2030-01-02', times: [], reminders: DEFAULT_REMINDERS });
}

describe('CirclePickerPage 1.4.6 first run', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearFirstRun();
    sessionStorage.clear();
    resetFirstCircleCreateForTests();
    resetFirstRunSendForTests();
    vi.mocked(getPendingInvites).mockResolvedValue([]);
    vi.mocked(getCurrentUser).mockResolvedValue({ id: 'user-1', first_name: 'Maria' } as never);
    useAuthStore.setState({
      user: { id: 'user-1', email: 'u@example.com', first_name: 'Maria' } as never,
      isAuthenticated: true,
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    useAuthStore.setState({ user: null, isAuthenticated: false });
  });

  it('POSITIVE (P1, a reload after the circle landed but before its id was written): this run\'s ONLY owned circle, created after the draft, is adopted and the item is sent there; no "not added" message', async () => {
    draftWithTask();
    const fresh = { ...circle('mine'), created_at: new Date(Date.now() + 1000).toISOString() } as Circle;
    vi.mocked(getCircles).mockResolvedValue([fresh]);
    vi.mocked(createEvent).mockResolvedValue({ id: 'e1' } as never);
    const dropped = vi.spyOn(Analytics, 'firstRunExistingAccountItemDropped').mockImplementation(() => {});
    renderPicker();
    await waitFor(() => expect(vi.mocked(createEvent)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createEvent).mock.calls[0][0]).toBe('mine');
    expect(vi.mocked(createCircle)).not.toHaveBeenCalled();
    expect(dropped).not.toHaveBeenCalled();
    expect(screen.queryByText(/was not added/)).not.toBeInTheDocument();
  });

  it('NEGATIVE (P1): an only circle made BEFORE this run (older than the draft, beyond the skew) is never adopted; the item is dropped', async () => {
    draftWithTask();
    vi.mocked(getCircles).mockResolvedValue([{ ...circle('old'), created_at: '2026-01-01T00:00:00Z' } as Circle]);
    renderPicker();
    expect(await screen.findByText('You already have a circle. Groceries was not added.')).toBeInTheDocument();
    expect(vi.mocked(createEvent)).not.toHaveBeenCalled();
  });

  it('NEGATIVE (P1): an only circle the account does not OWN is never adopted', async () => {
    draftWithTask();
    vi.mocked(getCircles).mockResolvedValue([
      { ...circle('theirs'), role: 'member', created_at: new Date(Date.now() + 1000).toISOString() } as Circle,
    ]);
    renderPicker();
    expect(await screen.findByText('You already have a circle. Groceries was not added.')).toBeInTheDocument();
    expect(vi.mocked(createEvent)).not.toHaveBeenCalled();
  });

  it('NEGATIVE (existing account): a drafted item is NOT added to the existing circle; the person is told and the draft deleted', async () => {
    vi.mocked(getCircles).mockResolvedValue([circle('old'), circle('old2')]);
    const dropped = vi.spyOn(Analytics, 'firstRunExistingAccountItemDropped').mockImplementation(() => {});
    draftWithTask();
    renderPicker();
    expect(await screen.findByText('You already have a circle. Groceries was not added.')).toBeInTheDocument();
    expect(dropped).toHaveBeenCalledWith('task');
    expect(peekFirstRunDraft()).toBeNull();
    expect(vi.mocked(createCircle)).not.toHaveBeenCalled();
    expect(vi.mocked(createEvent)).not.toHaveBeenCalled();
  });

  it('NEGATIVE (existing account, skipped item): the no-item message, no free text in analytics', async () => {
    vi.mocked(getCircles).mockResolvedValue([circle('old'), circle('old2')]);
    const dropped = vi.spyOn(Analytics, 'firstRunExistingAccountItemDropped').mockImplementation(() => {});
    setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
    setFirstRunItem(null);
    renderPicker();
    expect(await screen.findByText('You already have a circle.')).toBeInTheDocument();
    expect(dropped).toHaveBeenCalledWith(null);
    expect(JSON.stringify(dropped.mock.calls)).not.toContain('Rosa');
  });

  it('POSITIVE: a new account with a drafted task gets the circle AND the task, then the draft is deleted', async () => {
    vi.mocked(getCircles).mockResolvedValue([]);
    vi.mocked(createCircle).mockResolvedValue(circle('new'));
    vi.mocked(createEvent).mockResolvedValue({ id: 'e1' } as never);
    const sent = vi.spyOn(Analytics, 'firstRunItemSent').mockImplementation(() => {});
    draftWithTask();
    renderPicker();
    await waitFor(() => expect(vi.mocked(createEvent)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createCircle)).toHaveBeenCalledWith(
      { recipient_name: 'Rosa', is_self_care: false },
      expect.objectContaining({ idempotencyKey: expect.any(String) })
    );
    expect(vi.mocked(createEvent).mock.calls[0][0]).toBe('new');
    expect(vi.mocked(createEvent).mock.calls[0][1]).toMatchObject({ title: 'Groceries', assigned_to: null });
    await waitFor(() => expect(peekFirstRunDraft()).toBeNull());
    expect(sent).toHaveBeenCalledWith({ itemType: 'task', success: true, failureReason: null, retried: false });
    fireEvent.click(await screen.findByTestId('first-run-payoff-continue', {}, { timeout: 3000 }));
    expect(await screen.findByTestId('overview-page', {}, { timeout: 3000 })).toBeInTheDocument();
  });

  // ── 1.4.6 build 6: the payoff ──
  const arrange = (): void => {
    vi.mocked(getCircles).mockResolvedValue([]);
    vi.mocked(createCircle).mockResolvedValue(circle('new'));
    vi.mocked(createEvent).mockResolvedValue({ id: 'e1' } as never);
  };
  const heading = (): Promise<HTMLElement> => screen.findByTestId('first-run-payoff', {}, { timeout: 3000 });

  it('POSITIVE payoff: "saved" (never "reminder is set"), a labelled Example, warm page, anonymous events, Continue', async () => {
    arrange();
    const viewed = vi.spyOn(Analytics, 'firstRunPayoffViewed');
    const action = vi.spyOn(Analytics, 'firstRunPayoffAction');
    draftWithTask();
    renderPicker();
    const payoff = await heading();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent("Rosa's task is saved.");
    expect(payoff).toHaveTextContent('When someone marks it done, everyone in the circle sees it.');
    expect(screen.getByTestId('first-run-payoff-example')).toHaveTextContent('Example');
    // NEGATIVE: the card is made up, never what the person typed; a browser promises no reminder.
    expect(payoff).not.toHaveTextContent('Groceries');
    expect(payoff).not.toHaveTextContent(/reminder is set|Turn on reminders/);
    expect(screen.getByTestId('warm-area')).toContainElement(payoff);
    expect(viewed.mock.calls).toEqual([[{ itemType: 'task', state: 'saved', asNeeded: false }]]);
    const go = screen.getByTestId('first-run-payoff-continue');
    fireEvent.click(go);
    fireEvent.click(go);
    expect(await screen.findByTestId('overview-page')).toBeInTheDocument();
    expect(action.mock.calls).toEqual([[{ action: 'continue', state: 'saved' }]]);
  });

  it('POSITIVE payoff after Skip: the circle is ready', async () => {
    arrange();
    setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
    setFirstRunItem(null);
    renderPicker();
    await heading();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent("Rosa's circle is ready.");
    expect(vi.mocked(createEvent)).not.toHaveBeenCalled();
  });

  it('NEGATIVE payoff: an account that already has a circle (an invitee, a returning person) never sees it', async () => {
    arrange();
    vi.mocked(getCircles).mockResolvedValue([{ ...circle('theirs'), role: 'member' } as Circle]);
    draftWithTask();
    renderPicker();
    expect(await screen.findByTestId('overview-page', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByTestId('first-run-payoff')).not.toBeInTheDocument();
    expect(vi.mocked(createCircle)).not.toHaveBeenCalled();
  });

  it('NEGATIVE: an item that fails to send keeps the draft (with the circle id) and offers Retry; no second circle', async () => {
    vi.mocked(getCircles).mockResolvedValue([]);
    vi.mocked(createCircle).mockResolvedValue(circle('new'));
    vi.mocked(createEvent).mockRejectedValue(new Error('network'));
    draftWithTask();
    renderPicker();
    expect(await screen.findByTestId('first-run-circle-retry')).toBeInTheDocument();
    // Nothing is "saved" until it is: no payoff on a failed send.
    expect(screen.queryByTestId('first-run-payoff')).not.toBeInTheDocument();
    expect(peekFirstRunDraft()).toMatchObject({ circleId: 'new', sentCount: 0 });
    expect(vi.mocked(createCircle)).toHaveBeenCalledTimes(1);
  });

  it('POSITIVE: no first name on the server asks "What\'s your first name?" before the circle is made', async () => {
    vi.mocked(getCircles).mockResolvedValue([]);
    vi.mocked(getCurrentUser).mockResolvedValue({ id: 'user-1', first_name: '' } as never);
    draftWithTask();
    renderPicker();
    expect(await screen.findByRole('heading', { name: "What's your first name?" })).toBeInTheDocument();
    expect(screen.getByTestId('fr-own-name-input')).toHaveValue('');
    expect(vi.mocked(createCircle)).not.toHaveBeenCalled();
  });

  it('POSITIVE: while the invitations load the page shows a spinner, never a blank page; it gives up after the cap', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(getCircles).mockResolvedValue([]);
    vi.mocked(getPendingInvites).mockReturnValue(new Promise(() => {}));
    draftWithTask();
    renderPicker();
    const wait = await screen.findByTestId('first-run-wait');
    expect(wait.querySelector('[role="status"], svg')).not.toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(WAIT_CAP_MS + 10);
    });
    await waitFor(() => expect(screen.queryByTestId('first-run-wait')).not.toBeInTheDocument());
    expect(vi.mocked(createCircle)).not.toHaveBeenCalled();
  });
});
