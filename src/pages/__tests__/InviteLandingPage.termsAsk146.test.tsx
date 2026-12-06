import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@/i18n';
import { apiClient } from '@/lib/api';
import { clearPendingInviteCode, peekPendingInviteCode, setPendingInviteCode } from '@/lib/pendingInviteCode';
import { resetNewAccountAskForTests, setNewAccountAsk } from '@/lib/newAccountAsk';
import { ToastProvider } from '@/components/ui';
import InviteLandingPage from '@/pages/InviteLandingPage';

// 1.4.6 (Fable): an invite link opened by an account created from the Login page does not join (or auto-accept a
// parked code) before the required boxes are ticked: the code waits, the first run (/circles) asks first.

const mockedPost = vi.mocked(apiClient.post);
const CODE = 'ABC123';
const ACCEPT_URL = `/invites/code/${CODE}/accept`;

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ isAuthenticated: true, isBootstrapping: false, user: { id: 'user-1' } }),
}));

const previewEnvelope = {
  success: true,
  data: {
    invite: {
      member_type: 'caregiver',
      circle: { name: "Rose's Care Team", recipient_name: 'Rose' },
      invited_by_name: 'Sarah',
      expires_at: '2099-07-01T00:00:00.000Z',
    },
  },
};

function renderLanding(): void {
  mockedPost.mockImplementation((() => Promise.resolve(previewEnvelope)) as never);
  render(
    <HelmetProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <MemoryRouter initialEntries={[`/invite/${CODE}`]}>
            <Routes>
              <Route path="/invite/:code" element={<InviteLandingPage />} />
              <Route path="/circles" element={<div data-testid="first-run-page" />} />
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
  localStorage.clear();
  resetNewAccountAskForTests();
  clearPendingInviteCode();
});

describe('InviteLandingPage: the Login-created account terms ask', () => {
  it('POSITIVE: pending, the page sends to the first run and parks the code for after the boxes', async () => {
    setNewAccountAsk({ userId: 'user-1', provider: 'google' });
    renderLanding();
    expect(await screen.findByTestId('first-run-page')).toBeInTheDocument();
    expect(peekPendingInviteCode()).toBe(CODE);
  });

  it('NEGATIVE: pending, a parked code is NEVER auto-accepted', async () => {
    setNewAccountAsk({ userId: 'user-1', provider: 'google' });
    setPendingInviteCode(CODE);
    renderLanding();
    await screen.findByTestId('first-run-page');
    await new Promise((r) => setTimeout(r, 50));
    expect(mockedPost.mock.calls.filter(([url]) => url === ACCEPT_URL)).toHaveLength(0);
  });

  it('NEGATIVE: an established account (no ask) stays on the invite page', async () => {
    renderLanding();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('first-run-page')).not.toBeInTheDocument();
  });
});
