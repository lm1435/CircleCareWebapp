import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import i18n from '@/i18n';
import PendingInvitesPage from '@/pages/PendingInvitesPage';
import { Analytics } from '@/lib/analytics';
import type { PendingInvite } from '@/api/invites';

// Stage 5 Task 5.5/5.7 — the current user's pending invites with Accept.

const acceptMutate = vi.fn();
let acceptPending = false;
const usePendingInvitesResult: {
  data: PendingInvite[] | undefined;
  isPending: boolean;
  isError: boolean;
  refetch: () => void;
} = { data: [], isPending: false, isError: false, refetch: vi.fn() };

const useCirclesResult: { data: unknown[] | undefined; isPending: boolean; isError: boolean } = {
  data: [],
  isPending: false,
  isError: false,
};
vi.mock('@/hooks/useCircles', () => ({ useCircles: () => useCirclesResult }));

vi.mock('@/hooks/useInvites', () => ({
  useDeclineInvite: () => ({ mutate: vi.fn(), isPending: false }),
  usePendingInvites: () => usePendingInvitesResult,
  useAcceptInvite: () => ({ mutate: acceptMutate, isPending: acceptPending }),
}));

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});

// The backend's accept `data` (POST /invites/:inviteId/accept).
const ACCEPT_RESULT = {
  circle: { id: 'c1', name: "Mom's Care", recipient_name: 'Rose', owner_id: 'o-1' },
  view_only: false,
  message: 'Successfully joined the circle',
};

const showToast = vi.fn();
vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui')>();
  return { ...actual, useToast: () => ({ showToast }) };
});

// R4-5 onboarding funnel — accepting an invite must report completion (the
// once-per-browser guard lives inside the mocked module).
const trackOnboardingCompleted = vi.fn();
vi.mock('@/lib/onboardingAnalytics', () => ({
  trackOnboardingCompleted: (path: string) => trackOnboardingCompleted(path),
}));

// The join-by-code modal has its own tests (JoinCircleModal.*); here it is a stub that reports a join.
vi.mock('@/components/circles/JoinCircleModal', () => ({
  JoinCircleModal: ({
    onClose,
    onJoined,
    firstRun,
  }: {
    onClose: () => void;
    onJoined: (circleId: string) => void;
    firstRun?: boolean;
  }) => (
    <div
      role="dialog"
      aria-label="Join a circle"
      data-testid="join-circle-modal"
      data-first-run={String(firstRun === true)}
    >
      <button type="button" onClick={() => onJoined('c-joined')}>
        stub-joined
      </button>
      <button type="button" onClick={onClose}>
        stub-close
      </button>
    </div>
  ),
}));

function makeInvite(overrides: Partial<PendingInvite> = {}): PendingInvite {
  return {
    id: 'inv-1',
    member_type: 'caregiver',
    circle: { id: 'c1', name: "Mom's Care", recipient_name: 'Rose' },
    invited_by: { email: 'luis@example.com', first_name: 'Luis', last_name: 'Meza' },
    created_at: '2026-06-01T00:00:00Z',
    expires_at: '2026-06-08T00:00:00Z',
    ...overrides,
  };
}

function renderPage(): void {
  render(
    <MemoryRouter>
      <PendingInvitesPage />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  acceptPending = false;
  usePendingInvitesResult.data = [];
  usePendingInvitesResult.isPending = false;
  usePendingInvitesResult.isError = false;
  useCirclesResult.data = [];
  useCirclesResult.isPending = false;
  useCirclesResult.isError = false;
});

describe('PendingInvitesPage', () => {
  it('renders an empty state when there are no invites', () => {
    usePendingInvitesResult.data = [];
    renderPage();
    expect(screen.getByText("Join someone's care circle")).toBeInTheDocument();
    expect(screen.getByTestId('how-does-this-work-join-a-circle')).toBeInTheDocument();
  });

  // Design pass 1.4.4: the empty state has a next step.
  it('P3: the empty state offers "Enter an invite code", which opens the join modal and reports the tap', async () => {
    const tapped = vi.spyOn(Analytics, 'pendingInvitesEnterCodeTapped');
    renderPage();
    expect(screen.queryByTestId('join-circle-modal')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Enter an invite code' }));
    expect(screen.getByTestId('join-circle-modal')).toBeInTheDocument();
    expect(tapped).toHaveBeenCalledTimes(1);
    // The help link stays beside it.
    expect(screen.getByTestId('how-does-this-work-join-a-circle')).toBeInTheDocument();
  });

  it('P3: a join from the modal navigates to the joined circle; closing the modal does not', async () => {
    renderPage();
    await userEvent.click(screen.getByTestId('pending-invites-enter-code'));
    await userEvent.click(screen.getByRole('button', { name: 'stub-close' }));
    expect(screen.queryByTestId('join-circle-modal')).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('pending-invites-enter-code'));
    await userEvent.click(screen.getByRole('button', { name: 'stub-joined' }));
    expect(navigate).toHaveBeenCalledWith('/circles/c-joined');
  });

  const openJoin = async () => {
    renderPage();
    await userEvent.click(screen.getByTestId('pending-invites-enter-code'));
    return screen.getByTestId('join-circle-modal');
  };

  it('P: a user with NO circles joins as a first run (the funnel\'s join step)', async () => {
    expect((await openJoin()).dataset.firstRun).toBe('true');
  });

  it('N: a user who already has a circle does NOT join as a first run', async () => {
    useCirclesResult.data = [{ id: 'c-existing' }];
    expect((await openJoin()).dataset.firstRun).toBe('false');
  });

  it('N: while the circles list is loading or failed, the join is not claimed as a first run', async () => {
    useCirclesResult.data = undefined;
    useCirclesResult.isPending = true;
    expect((await openJoin()).dataset.firstRun).toBe('false');
  });

  it('N: with pending invites listed, no "Enter an invite code" button and no modal', () => {
    usePendingInvitesResult.data = [makeInvite()];
    renderPage();
    expect(screen.queryByRole('button', { name: 'Enter an invite code' })).toBeNull();
    expect(screen.queryByTestId('join-circle-modal')).toBeNull();
  });

  it('N: while loading or on error, no "Enter an invite code" button and no tap event', () => {
    const tapped = vi.spyOn(Analytics, 'pendingInvitesEnterCodeTapped');
    usePendingInvitesResult.isPending = true;
    usePendingInvitesResult.data = undefined;
    renderPage();
    expect(screen.queryByTestId('pending-invites-enter-code')).toBeNull();
    expect(tapped).not.toHaveBeenCalled();
  });

  it('P: the button label is Spanish in Spanish', async () => {
    await i18n.changeLanguage('es');
    try {
      renderPage();
      expect(
        screen.getByRole('button', { name: 'Ingresar un código de invitación' })
      ).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('lists invites with the inviter and recipient', () => {
    usePendingInvitesResult.data = [makeInvite()];
    renderPage();
    expect(
      screen.getByText('Luis Meza invited you to help care for Rose')
    ).toBeInTheDocument();
    expect(screen.getByText("Mom's Care")).toBeInTheDocument();
    // The help link belongs to the empty state only.
    expect(screen.queryByTestId('how-does-this-work-join-a-circle')).toBeNull();
  });

  // Care-recipient identity is coral, never terracotta (terracotta reads as danger).
  it('gives the care-recipient role badge the coral variant, not terracotta', () => {
    usePendingInvitesResult.data = [makeInvite({ member_type: 'care_recipient' })];
    renderPage();

    const badge = screen.getByText('Care recipient');
    expect(badge.className).toContain('bg-coral-soft');
    expect(badge.className).not.toContain('terracotta');
  });

  // ONE ACCENT (owner 2026-11-08, mobile parity): only the first acceptable Accept is filled.
  it('fills the first invite\'s Accept and outlines the others; an expired one is skipped', () => {
    const past = new Date(Date.now() - 86400_000).toISOString();
    const future = new Date(Date.now() + 5 * 86400_000).toISOString();
    usePendingInvitesResult.data = [
      makeInvite({ id: 'inv-old', expires_at: past }),
      makeInvite({ id: 'inv-a', expires_at: future }),
      makeInvite({ id: 'inv-b', expires_at: future }),
    ];
    renderPage();
    const accepts = screen.getAllByRole('button', { name: 'Accept' });
    expect(accepts).toHaveLength(3);
    expect(accepts[0].className).not.toContain('bg-primary-fill');
    expect(accepts[1].className).toContain('bg-primary-fill');
    expect(accepts[2].className).not.toContain('bg-primary-fill');
    expect(accepts[2].className).toContain('border-primary-outline');
  });

  it('falls back to the inviter email when there is no name', () => {
    usePendingInvitesResult.data = [
      makeInvite({ invited_by: { email: 'anon@example.com', first_name: null, last_name: null } }),
    ];
    renderPage();
    expect(
      screen.getByText('anon@example.com invited you to help care for Rose')
    ).toBeInTheDocument();
  });

  it('accepting an invite fires useAcceptInvite with the invite id', async () => {
    const user = userEvent.setup();
    usePendingInvitesResult.data = [makeInvite()];
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(acceptMutate).toHaveBeenCalledTimes(1);
    expect(acceptMutate.mock.calls[0][0]).toEqual({ inviteId: 'inv-1' });
  });

  it('names the joined circle in a toast and opens it (parity with mobile)', async () => {
    const user = userEvent.setup();
    usePendingInvitesResult.data = [makeInvite()];
    acceptMutate.mockImplementation((_vars, opts) => opts?.onSuccess?.(ACCEPT_RESULT));
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(showToast).toHaveBeenCalledWith("You've joined Mom's Care.", 'success');
    expect(navigate).toHaveBeenCalledWith('/circles/c1');
    // R4-5: successful accept reports onboarding completion via the join path.
    expect(trackOnboardingCompleted).toHaveBeenCalledWith('joined');
  });

  it('opens the circle the RESPONSE names', async () => {
    const user = userEvent.setup();
    usePendingInvitesResult.data = [makeInvite()];
    acceptMutate.mockImplementation((_vars, opts) =>
      opts?.onSuccess?.({
        ...ACCEPT_RESULT,
        circle: { ...ACCEPT_RESULT.circle, id: 'c-from-response', name: 'Renamed Care' },
      })
    );
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(showToast).toHaveBeenCalledWith("You've joined Renamed Care.", 'success');
    expect(navigate).toHaveBeenCalledWith('/circles/c-from-response');
  });

  it('a null circle in the response falls back to the listed invite circle', async () => {
    const user = userEvent.setup();
    usePendingInvitesResult.data = [makeInvite()];
    acceptMutate.mockImplementation((_vars, opts) =>
      opts?.onSuccess?.({ ...ACCEPT_RESULT, circle: null })
    );
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(showToast).toHaveBeenCalledWith("You've joined Mom's Care.", 'success');
    expect(navigate).toHaveBeenCalledWith('/circles/c1');
  });

  // WB4 — this list is a THIRD invite_accepted source (distinct from the
  // invite-link landing page and the join-by-code modal); it must be explicit
  // rather than an implicit "no source" event.
  it('fires invite_accepted with an explicit source (WB4)', async () => {
    const inviteAccepted = vi.spyOn(Analytics, 'inviteAccepted');
    const user = userEvent.setup();
    usePendingInvitesResult.data = [makeInvite()];
    acceptMutate.mockImplementation((_vars, opts) => opts?.onSuccess?.(ACCEPT_RESULT));
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(inviteAccepted).toHaveBeenCalledWith('c1', 'in_app');
  });

  it('does NOT report onboarding completion when the accept fails', async () => {
    const user = userEvent.setup();
    usePendingInvitesResult.data = [makeInvite()];
    acceptMutate.mockImplementation((_vars, opts) => opts?.onError?.(new Error('boom')));
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(trackOnboardingCompleted).not.toHaveBeenCalled();
  });

  it('does not navigate or toast success when the accept fails', async () => {
    const user = userEvent.setup();
    usePendingInvitesResult.data = [makeInvite()];
    acceptMutate.mockImplementation((_vars, opts) => opts?.onError?.(new Error('boom')));
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(navigate).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalledWith(expect.any(String), 'success');
  });

  it('explains that invitations can simply be left pending', () => {
    usePendingInvitesResult.data = [makeInvite()];
    renderPage();
    expect(
      screen.getByText(
        'Not ready to join? You can simply leave an invitation here — nothing happens until you accept.'
      )
    ).toBeInTheDocument();
  });

  it('renders an error state with retry', async () => {
    const user = userEvent.setup();
    usePendingInvitesResult.isError = true;
    renderPage();
    expect(screen.getByRole('alert')).toHaveTextContent('Unable to load invitations');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(usePendingInvitesResult.refetch).toHaveBeenCalled();
  });
  // ── Expiry deadline (mobile parity) ──────────────────────────────────────
  //
  // `expires_at` was already on every pending invite; this list showed nothing,
  // so an invitee had no way to tell how long they had to accept.
  describe('expiry deadline', () => {
    // i18n is a module singleton — hand it back in English.
    afterEach(async () => {
      await i18n.changeLanguage('en');
    });

    it('shows the deadline from expires_at', () => {
      usePendingInvitesResult.data = [makeInvite()];
      renderPage();

      expect(screen.getByText('Expires')).toBeInTheDocument();
      // 2026-06-08T00:00:00Z in the test env locale (en-US).
      expect(screen.getByText(/Ju(ne|ly) \d+/)).toBeInTheDocument();
    });

    it('labels the deadline in Spanish', async () => {
      await i18n.changeLanguage('es');
      usePendingInvitesResult.data = [makeInvite()];
      renderPage();

      expect(screen.getByText('Vence')).toBeInTheDocument();
    });

    // A formatting problem must never make a usable invite look broken.
    it('omits the deadline when expires_at is unparseable', () => {
      usePendingInvitesResult.data = [makeInvite({ expires_at: 'not-a-date' })];
      renderPage();

      expect(screen.queryByText('Expires')).not.toBeInTheDocument();
      expect(screen.queryByText(/Invalid Date/)).not.toBeInTheDocument();
    });
  });
});

// ── 1.4.6: a refused accept is one full state, not a banner ─────────────────
describe('PendingInvitesPage — refused accept (1.4.6)', () => {
  beforeEach(() => {
    usePendingInvitesResult.data = [makeInvite()];
  });

  it('P4 a used invite (detail used) shows "used by another account", no Sign in, and Not now returns to the list', async () => {
    const user = userEvent.setup();
    acceptMutate.mockImplementation((_v, opts) =>
      opts?.onError?.({ error: { code: 'INVITE_ALREADY_USED', detail: 'used' } })
    );
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(await screen.findByRole('heading', { name: 'This invite was used by another account' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByTestId('invite-refused')).not.toBeInTheDocument();
  });

  it('N2 old server (no detail): neutral screen', async () => {
    const user = userEvent.setup();
    acceptMutate.mockImplementation((_v, opts) => opts?.onError?.({ error: { code: 'INVITE_ALREADY_USED' } }));
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(await screen.findByRole('heading', { name: 'This invite can’t be used anymore' })).toBeInTheDocument();
  });

  it('N a transient failure shows no refusal screen (the hook toasts it)', async () => {
    const user = userEvent.setup();
    acceptMutate.mockImplementation((_v, opts) => opts?.onError?.({ error: { code: 'SERVER_ERROR' } }));
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(screen.queryByTestId('invite-refused')).not.toBeInTheDocument();
  });

  it('P5 a member (member_of) goes into the circle with the already-a-member message', async () => {
    const user = userEvent.setup();
    acceptMutate.mockImplementation((_v, opts) =>
      opts?.onError?.({
        error: { code: 'INVITE_ALREADY_USED', detail: 'used', member_of: { circle_id: 'c-9', circle_name: 'Rosa' } },
      })
    );
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(navigate).toHaveBeenCalledWith('/circles/c-9');
    expect(showToast).toHaveBeenCalledWith('You’re already a member of this circle.', 'success');
    expect(screen.queryByTestId('invite-refused')).not.toBeInTheDocument();
  });
});
