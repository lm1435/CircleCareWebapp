import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@/i18n';
import { AuthGuard } from '@/components/AuthGuard';
import { useAuthStore } from '@/store/authStore';
import { resetNewAccountAskForTests, setNewAccountAsk } from '@/lib/newAccountAsk';

// 1.4.6 (Fable): an account created from the Login page answers the required boxes before ANY exit. They live on
// /circles (the first run); every other signed-in route leads there until they are recorded.

const user = { id: 'user-1', email: 'pat@example.com', first_name: 'Pat', last_name: 'Rivera' };

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        {['/circles', '/invites', '/circles/:circleId/calendar', '/profile'].map((p) => (
          <Route
            key={p}
            path={p}
            element={
              <AuthGuard>
                <div>page {p}</div>
              </AuthGuard>
            }
          />
        ))}
      </Routes>
    </MemoryRouter>
  );
}

describe('AuthGuard: the Login-created account terms ask', () => {
  beforeEach(() => {
    resetNewAccountAskForTests();
    useAuthStore.setState({ isBootstrapping: false, isAuthenticated: true, user: user as never });
  });
  afterEach(() => useAuthStore.setState({ isAuthenticated: false, user: null }));

  it.each(['/invites', '/circles/c-1/calendar', '/profile'])(
    'POSITIVE: pending, %s leads to the first run (/circles)',
    (path) => {
      setNewAccountAsk({ userId: 'user-1', provider: 'apple' });
      renderAt(path);
      expect(screen.getByText('page /circles')).toBeInTheDocument();
    }
  );

  it('NEGATIVE: /circles itself (where the boxes are) is not redirected', () => {
    setNewAccountAsk({ userId: 'user-1', provider: 'apple' });
    renderAt('/circles');
    expect(screen.getByText('page /circles')).toBeInTheDocument();
  });

  it('NEGATIVE: an established account (no ask) goes where it asked', () => {
    renderAt('/invites');
    expect(screen.getByText('page /invites')).toBeInTheDocument();
  });

  it("NEGATIVE: another account's ask never holds this one", () => {
    setNewAccountAsk({ userId: 'someone-else', provider: 'google' });
    renderAt('/invites');
    expect(screen.getByText('page /invites')).toBeInTheDocument();
  });
});
