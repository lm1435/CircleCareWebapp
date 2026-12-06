import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import '@/i18n';
import LoginPage from '@/pages/LoginPage';
import { Analytics } from '@/lib/analytics';
import { markSignedInBefore } from '@/lib/signedInBefore';
import { setPendingHealthConsent, consumePendingHealthConsent } from '@/lib/pendingHealthConsent';
import { supabase } from '@/lib/supabase';

// 1.4.6 (mock 02, right): Sign in is the landing for someone signed in here before; its bottom row is two doors.

function Where(): JSX.Element {
  const loc = useLocation();
  return <div data-testid="where" data-state={JSON.stringify(loc.state ?? null)}>{loc.pathname}</div>;
}

function renderLogin(): void {
  render(
    <MemoryRouter initialEntries={['/login']}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

describe('LoginPage 1.4.6', () => {
  it('POSITIVE: "Start a new care circle" opens the first run', async () => {
    renderLogin();
    await userEvent.setup().click(screen.getByTestId('login-start-new-circle'));
    expect(screen.getByTestId('where')).toHaveTextContent('/signup');
    expect(screen.getByTestId('where').dataset.state).toBe('null');
  });

  it('POSITIVE: "I have an invite code" opens the code page', async () => {
    renderLogin();
    await userEvent.setup().click(screen.getByTestId('login-invite-code'));
    expect(screen.getByTestId('where').dataset.state).toContain('"stage":"code"');
  });

  it('POSITIVE: a returning browser reports the landing as returning', () => {
    const viewed = vi.spyOn(Analytics, 'firstRunLandingViewed').mockImplementation(() => {});
    markSignedInBefore();
    renderLogin();
    expect(viewed).toHaveBeenCalledWith('returning');
  });

  it('NEGATIVE: a browser that never signed in does not report a returning landing', () => {
    const viewed = vi.spyOn(Analytics, 'firstRunLandingViewed').mockImplementation(() => {});
    renderLogin();
    expect(viewed).not.toHaveBeenCalled();
  });

  it('NEGATIVE: an OAuth sign-in drops a health consent an abandoned sign-up left parked', async () => {
    vi.mocked(supabase.auth.signInWithOAuth).mockResolvedValue({ data: {}, error: null } as never);
    setPendingHealthConsent();
    renderLogin();
    await userEvent.setup().click(screen.getByRole('button', { name: /Continue with Google/ }));
    expect(consumePendingHealthConsent()).toBe(false);
  });
});
