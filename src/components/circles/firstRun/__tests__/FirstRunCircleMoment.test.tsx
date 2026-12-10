import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '@/i18n';
import { Analytics } from '@/lib/analytics';
import { clearFirstRun, peekFirstRunDraft, type FirstRunDraft } from '@/lib/firstRunDraft';
import { createFirstCircleOnce } from '@/lib/firstRunCreate';
import { getCurrentUser } from '@/api/users';
import { resetFirstRunFunnelForTests } from '@/lib/firstRunFunnel';
import { peekOnboardingPaywallPending } from '@/lib/onboardingPaywall';
import { useAuthStore } from '@/store/authStore';
import { FirstRunCircleMoment } from '../FirstRunCircleMoment';

// M2, the circle forms: the automatic POST /circles once the session exists. Positive + negative.

vi.mock('@/lib/firstRunCreate', () => ({ createFirstCircleOnce: vi.fn(), sendFirstRunItems: vi.fn(async () => ({ sent: 0, itemType: null })) }));
vi.mock('@/api/users', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/users')>();
  return { ...actual, getCurrentUser: vi.fn(), updateProfile: vi.fn() };
});
const subscription = vi.hoisted(() => ({ tier: 'free' as string | undefined }));
vi.mock('@/hooks/useSubscriptionStatus', () => ({
  useSubscriptionStatus: () => ({ data: subscription.tier ? { tier: subscription.tier } : undefined }),
}));
const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});

const mockCreate = vi.mocked(createFirstCircleOnce);
const CIRCLE = { id: 'c1', recipient_name: 'Rosa', role: 'owner' } as never;
let autoCreated: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  clearFirstRun();
  resetFirstRunFunnelForTests();
  subscription.tier = 'free';
  useAuthStore.setState({ user: { id: 'u1', first_name: 'Maria', last_name: 'Lopez' } as never });
  vi.mocked(getCurrentUser).mockResolvedValue({ id: 'u1', first_name: 'Maria' } as never);
  autoCreated = vi.spyOn(Analytics, 'circleAutoCreated').mockImplementation(() => {});
  vi.spyOn(Analytics, 'circleCreated').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunCircleMoment').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function renderMoment(draft: FirstRunDraft) {
  const qc = new QueryClient();
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <FirstRunCircleMoment draft={draft} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const KEY = 'fr-key-0123456789abcdef';
const BASE: FirstRunDraft = {
  v: 2,
  relationship: 'parent',
  recipientName: 'Rosa',
  isSelfCare: false,
  need: 'task',
  item: null,
  itemSkipped: true,
  savedAt: Date.now(),
  createKey: KEY,
  itemKeys: [],
  sentCount: 0,
};
const ROSA: FirstRunDraft = BASE;

describe('FirstRunCircleMoment', () => {
  it('POSITIVE: a name creates a circle with that name, the title is announced, then Today opens (no wizard state, 1.4.6)', async () => {
    window.sessionStorage.setItem('cc.firstRun.draft', JSON.stringify(ROSA));
    mockCreate.mockResolvedValue({ circle: CIRCLE, existed: false });
    renderMoment(ROSA);
    await waitFor(() => expect(mockCreate).toHaveBeenCalledWith({ recipient_name: 'Rosa', is_self_care: false }, KEY));
    expect(await screen.findByText("Rosa's circle is ready.")).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent("Rosa's circle is ready.");
    expect(autoCreated).toHaveBeenCalledWith(expect.objectContaining({ success: true, retried: false }));
    // Deleted once everything is on the server.
    expect(peekFirstRunDraft()).toBeNull();
    // The paywall is OWED (first circle, free), not shown.
    expect(peekOnboardingPaywallPending()).toBe('c1');
    // Build 6: the payoff comes next, and nothing moves on until Continue.
    const go = await screen.findByTestId('first-run-payoff-continue', {}, { timeout: 3000 });
    expect(navigate).not.toHaveBeenCalled();
    await userEvent.click(go);
    expect(navigate).toHaveBeenCalledWith('/circles/c1', { replace: true });
  });

  it('POSITIVE: a zone picked under "Somewhere else" travels on the create call', async () => {
    mockCreate.mockResolvedValue({ circle: CIRCLE, existed: false });
    // Auckland is never the machine's own zone, so the "same as the browser" rule cannot swallow it.
    renderMoment({ ...ROSA, timezone: 'Pacific/Auckland' });
    await waitFor(() => expect(mockCreate).toHaveBeenCalled());
    expect(mockCreate).toHaveBeenCalledWith(
      { recipient_name: 'Rosa', is_self_care: false, timezone: 'Pacific/Auckland' },
      KEY
    );
  });

  it('NEGATIVE: no zone in the draft (automatic, or an old draft) sends no timezone key at all', async () => {
    mockCreate.mockResolvedValue({ circle: CIRCLE, existed: false });
    renderMoment(ROSA);
    await waitFor(() => expect(mockCreate).toHaveBeenCalled());
    expect(mockCreate.mock.calls[0][0]).not.toHaveProperty('timezone');
  });

  it('NEGATIVE: a self-care circle never sends a zone, and an invalid stored zone is dropped', async () => {
    mockCreate.mockResolvedValue({ circle: CIRCLE, existed: false });
    renderMoment({ ...BASE, recipientName: null, isSelfCare: true, relationship: 'self', timezone: 'Pacific/Auckland' });
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate.mock.calls[0][0]).not.toHaveProperty('timezone');
    cleanup();
    mockCreate.mockClear();
    renderMoment({ ...ROSA, timezone: 'Mars/Olympus' });
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate.mock.calls[0][0]).not.toHaveProperty('timezone');
  });

  it('POSITIVE: "It\'s for me" creates a self-care circle in the owner\'s own name', async () => {
    mockCreate.mockResolvedValue({ circle: { ...(CIRCLE as object), recipient_name: 'Maria Lopez' } as never, existed: false });
    renderMoment({ ...BASE, recipientName: null, isSelfCare: true, relationship: 'self' });
    await waitFor(() => expect(mockCreate).toHaveBeenCalled());
    expect(mockCreate).toHaveBeenCalledWith({ recipient_name: 'Maria Lopez', is_self_care: true }, KEY);
    expect(await screen.findByText('Your circle is ready.')).toBeInTheDocument();
  });

  it('NEGATIVE: the page is never flat while the circle forms (the photo stays), and is released on leaving', async () => {
    mockCreate.mockReturnValue(new Promise(() => {}));
    const onWarmPage = vi.fn();
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <FirstRunCircleMoment draft={ROSA} onWarmPage={onWarmPage} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    await waitFor(() => expect(mockCreate).toHaveBeenCalled());
    expect(onWarmPage.mock.calls).toEqual([[true]]);
    view.unmount();
    expect(onWarmPage).toHaveBeenLastCalledWith(false);
  });

  it('POSITIVE: a chosen date of birth goes with the circle; NEGATIVE: a future one is left out', async () => {
    mockCreate.mockResolvedValue({ circle: CIRCLE, existed: false });
    const withDob = { ...ROSA, recipientDob: '1948-03-09' };
    window.sessionStorage.setItem('cc.firstRun.draft', JSON.stringify(withDob));
    renderMoment(withDob);
    await waitFor(() =>
      expect(mockCreate).toHaveBeenCalledWith({ recipient_name: 'Rosa', is_self_care: false, recipient_dob: '1948-03-09' }, KEY)
    );
    cleanup();
    mockCreate.mockClear();
    const future = { ...ROSA, recipientDob: '2999-01-01' };
    window.sessionStorage.setItem('cc.firstRun.draft', JSON.stringify(future));
    renderMoment(future);
    await waitFor(() => expect(mockCreate).toHaveBeenCalledWith({ recipient_name: 'Rosa', is_self_care: false }, KEY));
  });

  it('NEGATIVE: the ring never reads ready before the create answers', async () => {
    mockCreate.mockReturnValue(new Promise(() => {}));
    renderMoment(ROSA);
    await waitFor(() => expect(mockCreate).toHaveBeenCalled());
    expect(screen.getByTestId('first-run-circle-moment')).toHaveAttribute('data-state', 'forming');
    expect(screen.queryByText("Rosa's circle is ready.")).not.toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a failed create shows the existing copy with Retry, keeps the name, navigates nowhere; Retry succeeds as retried', async () => {
    window.sessionStorage.setItem('cc.firstRun.draft', JSON.stringify(ROSA));
    mockCreate.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ circle: CIRCLE, existed: false });
    renderMoment(ROSA);
    expect(
      await screen.findByText("We couldn't create your circle just now. Nothing was lost — please try again.")
    ).toBeInTheDocument();
    expect(peekFirstRunDraft()).toMatchObject({ recipientName: 'Rosa' });
    expect(autoCreated).toHaveBeenCalledWith(expect.objectContaining({ success: false, retried: false }));
    expect(navigate).not.toHaveBeenCalled();
    await act(async () => {
      await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    });
    expect(await screen.findByText("Rosa's circle is ready.")).toBeInTheDocument();
    expect(autoCreated).toHaveBeenLastCalledWith(expect.objectContaining({ success: true, retried: true }));
    // NEGATIVE: Retry re-sends the SAME Idempotency-Key, so the server can only ever make one circle.
    expect(mockCreate.mock.calls.map((c) => c[1])).toEqual([KEY, KEY]);
  });

  it('POSITIVE (owner 2026-11-22): a refused create is a failed circle_created with its reason; Retry that lands completes it', async () => {
    const stepFailed = vi.spyOn(Analytics, 'firstRunStepFailed').mockImplementation(() => {});
    const stepCompleted = vi.spyOn(Analytics, 'firstRunStepCompleted').mockImplementation(() => {});
    window.sessionStorage.setItem('cc.firstRun.draft', JSON.stringify(ROSA));
    mockCreate
      .mockRejectedValueOnce({ success: false, error: { code: 'SERVER_ERROR', message: 'Rosa failed' } })
      .mockResolvedValueOnce({ circle: CIRCLE, existed: false });
    renderMoment(ROSA);
    await screen.findByTestId('first-run-circle-error');
    expect(stepFailed).toHaveBeenCalledTimes(1);
    expect(stepFailed).toHaveBeenCalledWith('circle_created', 'server', 'email');
    expect(stepCompleted).not.toHaveBeenCalled();
    // The recipient's name never rides on the event.
    expect(JSON.stringify(stepFailed.mock.calls)).not.toContain('Rosa');
    await act(async () => {
      await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    });
    await screen.findByText("Rosa's circle is ready.");
    expect(stepCompleted).toHaveBeenCalledWith('circle_created', expect.any(String), 'email', 'c1');
    expect(stepFailed).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: a circle that already existed (an earlier request landed) is not counted as a second create', async () => {
    const created = vi.spyOn(Analytics, 'circleCreated');
    mockCreate.mockResolvedValue({ circle: CIRCLE, existed: true });
    renderMoment(ROSA);
    await screen.findByText("Rosa's circle is ready.");
    expect(created).not.toHaveBeenCalled();
    expect(autoCreated).toHaveBeenCalledWith(expect.objectContaining({ success: true, retried: true }));
  });

  it('POSITIVE: no first name on the server asks for it (empty, autocomplete given-name) before any create', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ id: 'u1', first_name: '' } as never);
    renderMoment(ROSA);
    const input = await screen.findByTestId('fr-own-name-input');
    expect(input).toHaveValue('');
    expect(input).toHaveAttribute('autocomplete', 'given-name');
    expect(input).toHaveAttribute('maxlength', '50');
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a first name on the server is never asked again', async () => {
    mockCreate.mockReturnValue(new Promise(() => {}));
    renderMoment(ROSA);
    await waitFor(() => expect(mockCreate).toHaveBeenCalled());
    expect(screen.queryByTestId('fr-own-name-input')).not.toBeInTheDocument();
  });
});
