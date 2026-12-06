import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '@/i18n';
import { apiClient } from '@/lib/api';
import { Analytics } from '@/lib/analytics';
import { ToastProvider } from '@/components/ui';
import InviteLandingPage from '@/pages/InviteLandingPage';

// 1.4.6 "one invite per person": every refused preview becomes its own state, keyed on `error.detail` and
// `error.member_of`; the old server (no detail) gets the neutral screen.
const mockedPost = vi.mocked(apiClient.post);
const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});
let authState: Record<string, unknown> = { isAuthenticated: false, isBootstrapping: false };
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => authState }));
vi.mock('@/hooks/useJoinCircle', () => ({
  useAcceptInviteByCode: () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }),
  useLookupInviteByCode: () => ({ mutate: vi.fn(), isPending: false }),
}));

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HelmetProvider>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <MemoryRouter initialEntries={['/invite/ABC123']}>
            <Routes>
              <Route path="/invite/:code" element={<InviteLandingPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>
    </HelmetProvider>
  );
}
const refuse = (code: string, extra: Record<string, unknown> = {}) =>
  mockedPost.mockRejectedValue({ success: false, error: { code, message: 'x', ...extra } });
const usedWith = (detail?: string, extra: Record<string, unknown> = {}) =>
  refuse('INVITE_ALREADY_USED', { ...(detail ? { detail } : {}), ...extra });

let refused: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  authState = { isAuthenticated: false, isBootstrapping: false };
  refused = vi.spyOn(Analytics, 'inviteRefused').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await i18n.changeLanguage('en');
});

describe('InviteLandingPage: refusal screens (1.4.6)', () => {
  it('P4 used, signed out: Sign in is the filled button, Ask for a new link below; logs reason used', async () => {
    usedWith('used');
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'This invite has already been used' })).toBeInTheDocument();
    expect(screen.getAllByRole('button').slice(0, 2).map((b) => b.textContent)).toEqual(['Sign in', 'Ask for a new link']);
    expect(refused).toHaveBeenCalledWith('used', 'invite_page', false);
  });

  it('P4 used, signed in non-member: "used by another account" with own email, no Sign in, Not now goes to circles', async () => {
    authState = { isAuthenticated: true, isBootstrapping: false, user: { id: 'u1', email: 'ana@example.com' } };
    usedWith('used');
    renderPage();
    expect(await screen.findByRole('heading', { name: 'This invite was used by another account' })).toBeInTheDocument();
    expect(screen.getByText('You’re signed in as ana@example.com.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(navigate).toHaveBeenCalledWith('/circles');
    expect(refused).toHaveBeenCalledWith('used_other_account', 'invite_page', true);
  });

  it.each([
    ['cancelled', 'This invite is no longer active'],
    ['declined', 'This invite is no longer active'],
    ['expired', 'This invite has expired'],
    ['archived', 'This circle is no longer active'],
  ])('P4 detail %s -> its own screen, never "used" (N2)', async (detail, title) => {
    usedWith(detail);
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.queryByText(/already been used|another account/i)).not.toBeInTheDocument();
  });

  it('N2 old server (no detail): the neutral "can’t be used anymore" screen', async () => {
    usedWith();
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'This invite can’t be used anymore' })).toBeInTheDocument();
    expect(screen.queryByText(/cancelled|declined|already been used/i)).not.toBeInTheDocument();
    expect(refused).toHaveBeenCalledWith('unspecified', 'invite_page', false);
  });

  it('P5 a member (member_of): no error, lands in that circle with the already-a-member message', async () => {
    authState = { isAuthenticated: true, isBootstrapping: false, user: { id: 'u1', email: 'ana@example.com' } };
    usedWith('used', { member_of: { circle_id: 'c-9', circle_name: 'Rosa' } });
    renderPage();
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/circles/c-9', { replace: true }));
    expect(await screen.findByText('You’re already a member of this circle.')).toBeInTheDocument();
    expect(screen.queryByTestId('invite-refused')).not.toBeInTheDocument();
    expect(refused).not.toHaveBeenCalled();
  });

  it('N4 a non-member never sees a circle name on a refused screen', async () => {
    authState = { isAuthenticated: true, isBootstrapping: false, user: { id: 'u1', email: 'ana@example.com' } };
    usedWith('used', { circle_name: 'Rosa' });
    renderPage();
    await screen.findByTestId('invite-refused');
    expect(document.body.textContent).not.toContain('Rosa');
  });

  it('P: unknown link signed out has no "Enter the code" on web (Ask for a new link + Sign in)', async () => {
    refuse('INVITE_NOT_FOUND');
    renderPage();
    expect(await screen.findByRole('heading', { name: 'We couldn’t find this invite' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enter the code' })).not.toBeInTheDocument();
  });

  it('P: unknown link signed in opens the join dialog from "Enter the code"', async () => {
    authState = { isAuthenticated: true, isBootstrapping: false, user: { id: 'u1', email: 'a@b.co' } };
    refuse('INVITE_NOT_FOUND');
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Enter the code' }));
    expect(await screen.findByLabelText(/^Invite code/)).toBeInTheDocument();
  });

  it('P6 Try again repeats the request once; a double click still makes ONE extra request (N10)', async () => {
    mockedPost.mockRejectedValueOnce({ success: false, error: { code: 'SERVER_ERROR' } });
    renderPage();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    mockedPost.mockReturnValue(new Promise(() => {}));
    const before = mockedPost.mock.calls.length;
    await userEvent.dblClick(retry);
    await waitFor(() => expect(mockedPost.mock.calls.length).toBe(before + 1));
  });

  it.each([
    ['a lost connection', { isAxiosError: true, code: 'ERR_NETWORK', message: 'Network Error' }],
    ['a 503', { response: { status: 503 } }],
    ['a 429', { success: false, error: { code: 'RATE_LIMIT' } }],
  ])('N3 %s is never shown as expired / invalid / used', async (_n, err) => {
    mockedPost.mockRejectedValue(err);
    renderPage();
    const alert = await screen.findByTestId('invite-refused');
    expect(alert).not.toHaveTextContent(/expired|find this invite|already been used|no longer active/i);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('P: the Spanish used screen reads the NOTES wording', async () => {
    await i18n.changeLanguage('es');
    usedWith('used');
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Esta invitación ya fue usada' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pedir un enlace nuevo' })).toBeInTheDocument();
  });
});
