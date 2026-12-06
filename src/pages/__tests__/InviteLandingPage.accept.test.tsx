import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '@/i18n';
import { apiClient } from '@/lib/api';
import { consumePendingInviteCode, setPendingInviteCode } from '@/lib/pendingInviteCode';
import { Analytics } from '@/lib/analytics';
import { ToastProvider } from '@/components/ui';
import InviteLandingPage from '@/pages/InviteLandingPage';
import { clickTwice } from '@/test/doubleSubmit';

// Auth-aware accept flow added for web parity with mobile. Mocks useAuth +
// the accept mutation + navigation; the preview request uses the global
// @/lib/api mock so the invite block renders.

const mockedPost = vi.mocked(apiClient.post);

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});

let authState = { isAuthenticated: false, isBootstrapping: false };
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => authState,
}));

const acceptMutate = vi.fn();
vi.mock('@/hooks/useJoinCircle', () => ({
  useAcceptInviteByCode: () => ({ mutateAsync: acceptMutate, isPending: false }),
}));

// R4-5 onboarding funnel — a successful landing-page accept must report
// completion (once-per-browser guard lives inside the mocked module).
const trackOnboardingCompleted = vi.fn();
vi.mock('@/lib/onboardingAnalytics', () => ({
  trackOnboardingCompleted: (path: string) => trackOnboardingCompleted(path),
}));

const validEnvelope = {
  success: true,
  data: {
    invite: {
      member_type: 'caregiver',
      circle: { name: "Rose's Care Team", recipient_name: 'Rose' },
      invited_by_name: 'Sarah',
      expires_at: '2026-07-01T00:00:00.000Z',
    },
  },
};

function renderPage(code = 'abc123') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HelmetProvider>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <MemoryRouter initialEntries={[`/invite/${code}`]}>
            <Routes>
              <Route path="/invite/:code" element={<InviteLandingPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>
    </HelmetProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  mockedPost.mockResolvedValue(validEnvelope);
  // clearAllMocks keeps implementations: default to an accept still in flight.
  acceptMutate.mockImplementation(() => new Promise(() => {}));
  authState = { isAuthenticated: false, isBootstrapping: false };
});

describe('InviteLandingPage — accept flow', () => {
  // An invitee is by definition likely to have no account yet, so create-account
  // is the PRIMARY action. Routing them to /login first is what produced 17 web
  // invite opens and 0 accepts through 2026-08-13.
  it('signed-out: create-account is primary and routes to signup preserving the invite', async () => {
    const user = userEvent.setup();
    renderPage('abc123');

    const createAccount = await screen.findByRole('button', {
      name: 'Create an account to join',
    });
    await user.click(createAccount);

    expect(navigate).toHaveBeenCalledWith('/signup', {
      state: { from: { pathname: '/invite/ABC123' } },
    });
    // The code is ALSO parked in sessionStorage — router state cannot survive
    // the OAuth redirect or the signup → verify-email flow. This is the ONLY
    // thing that brings the invitee back: SignUpPage hands off to
    // /verify-email, which has no router state to honor.
    expect(consumePendingInviteCode()).toBe('ABC123');
    expect(acceptMutate).not.toHaveBeenCalled();
  });

  it('signed-out: "I already have an account" still routes to login preserving the invite', async () => {
    const user = userEvent.setup();
    renderPage('abc123');

    const signIn = await screen.findByRole('button', {
      name: 'I already have an account',
    });
    await user.click(signIn);

    expect(navigate).toHaveBeenCalledWith('/login', {
      state: { from: { pathname: '/invite/ABC123' } },
    });
    expect(consumePendingInviteCode()).toBe('ABC123');
    expect(acceptMutate).not.toHaveBeenCalled();
  });

  it('authenticated render clears any parked pending code (already at the destination)', async () => {
    setPendingInviteCode('ABC123');
    authState = { isAuthenticated: true, isBootstrapping: false };
    renderPage('abc123');

    // The parked code matches, so the auto-accept is in flight ("Joining…").
    await screen.findByRole('button', { name: 'Joining…' });

    expect(consumePendingInviteCode()).toBeNull();
  });

  it('signed-in: accepts the invite, names the joined circle in a toast, and opens it', async () => {
    authState = { isAuthenticated: true, isBootstrapping: false };
    acceptMutate.mockResolvedValue({
      circle: { id: 'circle-joined-1', name: "Rose's Care Team", recipient_name: 'Rose', owner_id: 'o-1' },
      view_only: false,
      message: 'Successfully joined the circle',
    });
    const user = userEvent.setup();
    renderPage('abc123');

    const acceptBtn = await screen.findByRole('button', { name: 'Accept invitation' });
    await user.click(acceptBtn);

    expect(acceptMutate).toHaveBeenCalledWith('ABC123');
    expect(await screen.findByText("You've joined Rose's Care Team.")).toBeInTheDocument();
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/circles/circle-joined-1'));
    expect(navigate).not.toHaveBeenCalledWith('/circles');
    // R4-5: successful accept reports onboarding completion via the join path.
    expect(trackOnboardingCompleted).toHaveBeenCalledWith('joined');
  });

  it('signed-in: a null circle in the response → generic toast and the circle picker', async () => {
    authState = { isAuthenticated: true, isBootstrapping: false };
    acceptMutate.mockResolvedValue({
      circle: null,
      view_only: false,
      message: 'Successfully joined the circle',
    });
    const user = userEvent.setup();
    renderPage('abc123');

    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }));

    expect(await screen.findByText('You joined the circle.')).toBeInTheDocument();
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/circles'));
    expect(trackOnboardingCompleted).toHaveBeenCalledWith('joined');
  });

  it('signed-in: a blank circle name falls back to the generic copy but still opens the circle', async () => {
    authState = { isAuthenticated: true, isBootstrapping: false };
    acceptMutate.mockResolvedValue({
      circle: { id: 'circle-joined-2', name: '   ', recipient_name: null, owner_id: 'o-1' },
      view_only: true,
      message: 'Successfully joined the circle',
    });
    const user = userEvent.setup();
    renderPage('abc123');

    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }));

    expect(await screen.findByText('You joined the circle.')).toBeInTheDocument();
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/circles/circle-joined-2'));
  });

  it('signed-in: an already-member result does NOT report onboarding completion', async () => {
    authState = { isAuthenticated: true, isBootstrapping: false };
    acceptMutate.mockRejectedValue({ error: { code: 'ALREADY_MEMBER' } });
    const user = userEvent.setup();
    renderPage('abc123');

    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/circles'));
    // They already have circles — the picker will report 'existing' instead.
    expect(trackOnboardingCompleted).not.toHaveBeenCalled();
  });

  it('signed-in: an already-member result still lands on the circle picker', async () => {
    authState = { isAuthenticated: true, isBootstrapping: false };
    acceptMutate.mockRejectedValue({ error: { code: 'ALREADY_MEMBER' } });
    const user = userEvent.setup();
    renderPage('abc123');

    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/circles'));
  });

  it('signed-in: a failed accept surfaces a localized error', async () => {
    authState = { isAuthenticated: true, isBootstrapping: false };
    acceptMutate.mockRejectedValue({ error: { code: 'SERVER_ERROR' } });
    const user = userEvent.setup();
    renderPage('abc123');

    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "We couldn't add you to the circle just now. Try again — and if it keeps not working, ask for a fresh invite."
    );
    expect(navigate).not.toHaveBeenCalled();
  });
  it('signed-in: a failed accept reports error_occurred (invite_accept) with enums only', async () => {
    authState = { isAuthenticated: true, isBootstrapping: false };
    const spy = vi.spyOn(Analytics, 'errorOccurred').mockImplementation(() => {});
    acceptMutate.mockRejectedValue({ error: { code: 'INVITE_EXPIRED' } });
    const user = userEvent.setup();
    renderPage('abc123');

    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }));

    await screen.findByRole('alert');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe('invite_accept');
    expect(spy.mock.calls[0][2]).toEqual({
      source: 'invite_accept',
      action: 'create',
      error_kind: 'validation',
      code: 'INVITE_EXPIRED',
      fatal: false,
    });
    spy.mockRestore();
  });

  it('signed-in: ALREADY_MEMBER is a success path, not an error_occurred', async () => {
    authState = { isAuthenticated: true, isBootstrapping: false };
    const spy = vi.spyOn(Analytics, 'errorOccurred').mockImplementation(() => {});
    acceptMutate.mockRejectedValue({ error: { code: 'ALREADY_MEMBER' } });
    const user = userEvent.setup();
    renderPage('abc123');
    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/circles'));
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  // ── CIRCLE_ARCHIVED / CARE_RECIPIENT_EXISTS (mobile parity) ───────────────
  //
  // Both are 400s the backend now raises on the accept paths. Unmapped, they
  // read as "Try again — and if it keeps not working, ask for a fresh invite",
  // which is a retry prompt for something that can never succeed.
  describe('accept error codes', () => {
    // i18n is a module singleton — hand it back in English.
    afterEach(async () => {
      await i18n.changeLanguage('en');
    });

    async function failAcceptWith(code: string, acceptLabel = 'Accept invitation') {
      authState = { isAuthenticated: true, isBootstrapping: false };
      acceptMutate.mockRejectedValue({ error: { code } });
      const user = userEvent.setup();
      renderPage('abc123');
      await user.click(await screen.findByRole('button', { name: acceptLabel }));
      // The message keeps its role="alert" so it is announced, not just shown.
      return screen.findByRole('alert');
    }

    it('explains CIRCLE_ARCHIVED instead of offering a retry', async () => {
      const alert = await failAcceptWith('CIRCLE_ARCHIVED');

      expect(alert).toHaveTextContent('This circle is no longer active');
      expect(alert).toHaveTextContent('check with the circle owner');
      expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
      // A dead end, not a navigation.
      expect(navigate).not.toHaveBeenCalled();
    });

    it('explains CARE_RECIPIENT_EXISTS', async () => {
      const alert = await failAcceptWith('CARE_RECIPIENT_EXISTS');

      expect(alert).toHaveTextContent('This circle already has a care recipient');
      expect(alert).toHaveTextContent('send a caregiver invite instead');
      expect(navigate).not.toHaveBeenCalled();
    });

    /**
     * The three codes the API documents for accept that this page used to fall
     * through to `acceptFailed` ("something went wrong, try again"). Retrying
     * cannot help with any of them, and the visitor needs to know to ask for a
     * new link — JoinCircleModal has said so since it shipped.
     */
    it('explains INVITE_EXPIRED instead of offering a retry', async () => {
      const alert = await failAcceptWith('INVITE_EXPIRED');

      expect(alert).toHaveTextContent('This invite has expired');
      expect(alert).toHaveTextContent('Ask whoever invited you to send a new one.');
      expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
      expect(navigate).not.toHaveBeenCalled();
    });

    it('explains INVITE_ALREADY_USED', async () => {
      const alert = await failAcceptWith('INVITE_ALREADY_USED');
      // Old server (no detail), signed in: neutral words and no "Sign in" for a signed-in visitor.
      expect(alert).toHaveTextContent('This invite can\u2019t be used anymore');
      expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Not now' })).toBeInTheDocument();
      expect(navigate).not.toHaveBeenCalled();
    });

    it('sends ALREADY_MEMBER to the circles list rather than showing an error', async () => {
      // Being in the circle already IS the outcome the visitor wanted, so this
      // one is intercepted before `acceptErrorMessage` and navigates.
      await failAcceptWith('ALREADY_MEMBER').catch(() => undefined);
      await waitFor(() => expect(navigate).toHaveBeenCalledWith('/circles'));
    });

    it('renders the archived accept copy in Spanish', async () => {
      await i18n.changeLanguage('es');

      const alert = await failAcceptWith('CIRCLE_ARCHIVED', 'Aceptar invitación');

      expect(alert).toHaveTextContent('Este círculo ya no está activo');
      expect(alert).toHaveTextContent('consulte con la persona titular del círculo');
    });

    // The generic fallback the two new cases were carved out of is unchanged —
    // covered above by the SERVER_ERROR case, asserted here as a pair so a
    // broken mapping cannot pass by collapsing everything onto one message.
    it('leaves an unmapped code on the generic retry copy', async () => {
      const alert = await failAcceptWith('USER_NOT_FOUND');

      expect(alert).toHaveTextContent(
        "We couldn't add you to the circle just now. Try again — and if it keeps not working, ask for a fresh invite."
      );
    });
  });
});

// Regression — double submit. POST /invites/code/:code/accept is rate-limited
// twice over (`inviteGuessRateLimit` per IP + `inviteRedeemRateLimit` per
// user), and `disabled={accept.isPending}` on the button lands a render too
// late to reject a second press in the same tick.
describe('InviteLandingPage — double-accept guard', () => {
  it('fires the accept mutation exactly ONCE when the button is pressed twice in the same tick', async () => {
    authState = { isAuthenticated: true, isBootstrapping: false };
    // A mutation still in flight: the promise never settles, so the guard is
    // still held when the second press arrives.
    acceptMutate.mockImplementation(() => new Promise(() => {}));
    renderPage('abc123');

    await clickTwice(await screen.findByRole('button', { name: 'Accept invitation' }));

    expect(acceptMutate).toHaveBeenCalledTimes(1);
  });
});
