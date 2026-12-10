import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import '@/i18n';
import WelcomePage from '@/pages/WelcomePage';
import { AuthGuard, signedOutLanding } from '@/components/AuthGuard';
import { Analytics } from '@/lib/analytics';
import { SIGNED_IN_BEFORE_KEY, clearSignedInBefore, hasSignedInBefore, markSignedInBefore } from '@/lib/signedInBefore';
import { useAuthStore } from '@/store/authStore';

// 1.4.6 landing (contract "Signed-in-before flag"): never signed in here -> /welcome; signed in before -> /login.

function Where(): JSX.Element {
  const loc = useLocation();
  return <div data-testid="where" data-state={JSON.stringify(loc.state ?? null)}>{loc.pathname}</div>;
}

function renderAt(path: string): void {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/welcome" element={<WelcomePage />} />
        <Route path="/login" element={<Where />} />
        <Route path="/signup" element={<Where />} />
        <Route path="/" element={<AuthGuard><div>home</div></AuthGuard>} />
        <Route path="/circles" element={<AuthGuard><div>circles</div></AuthGuard>} />
        <Route path="/circles/:id" element={<AuthGuard><div>circle</div></AuthGuard>} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  useAuthStore.setState({ user: null, isAuthenticated: false, isBootstrapping: false });
});

describe('signed-in-before flag', () => {
  it('POSITIVE: mark / has / clear round-trip in localStorage', () => {
    expect(hasSignedInBefore()).toBe(false);
    markSignedInBefore();
    expect(localStorage.getItem(SIGNED_IN_BEFORE_KEY)).not.toBeNull();
    expect(hasSignedInBefore()).toBe(true);
    clearSignedInBefore();
    expect(hasSignedInBefore()).toBe(false);
  });

  it('POSITIVE: signedOutLanding sends a new visitor opening the app to /welcome', () => {
    expect(signedOutLanding('/')).toBe('/welcome');
    expect(signedOutLanding('/circles')).toBe('/welcome');
  });

  it('NEGATIVE: someone signed in here before, or a deep link, goes to Sign in, never the landing', () => {
    expect(signedOutLanding('/circles/abc')).toBe('/login');
    markSignedInBefore();
    expect(signedOutLanding('/')).toBe('/login');
    expect(signedOutLanding('/circles')).toBe('/login');
  });
});

describe('WelcomePage', () => {
  it('POSITIVE: a never-signed-in visitor at /circles lands on the welcome page, reported as new', async () => {
    const viewed = vi.spyOn(Analytics, 'firstRunLandingViewed').mockImplementation(() => {});
    renderAt('/circles');
    expect(await screen.findByTestId('welcome-page')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Care for them together.' })).toBeInTheDocument();
    expect(viewed).toHaveBeenCalledWith('new');
  });

  it('NEGATIVE: a visitor who signed in here before lands on Sign in, not the welcome page', () => {
    markSignedInBefore();
    renderAt('/circles');
    expect(screen.getByTestId('where')).toHaveTextContent('/login');
    expect(screen.queryByTestId('welcome-page')).not.toBeInTheDocument();
  });

  it('POSITIVE: Get started opens the first run; "I have an invite code" opens the code page', async () => {
    const u = userEvent.setup();
    renderAt('/welcome');
    await u.click(screen.getByTestId('welcome-start-circle'));
    expect(screen.getByTestId('where')).toHaveTextContent('/signup');
  });

  it('POSITIVE: "I have an invite code" passes stage code to sign up', async () => {
    const u = userEvent.setup();
    renderAt('/welcome');
    await u.click(screen.getByTestId('welcome-invite-button'));
    expect(screen.getByTestId('where')).toHaveTextContent('/signup');
    expect(screen.getByTestId('where').dataset.state).toContain('"stage":"code"');
  });

  it('POSITIVE: "I already have an account" goes to Sign in', async () => {
    const u = userEvent.setup();
    renderAt('/welcome');
    await u.click(screen.getByTestId('welcome-sign-in'));
    expect(screen.getByTestId('where')).toHaveTextContent('/login');
  });

  it('NEGATIVE: one filled button only (Get started); the others are not primary', () => {
    renderAt('/welcome');
    const buttons = [screen.getByTestId('welcome-sign-in'), screen.getByTestId('welcome-invite-button')];
    const primary = screen.getByTestId('welcome-start-circle').className;
    buttons.forEach((b) => expect(b.className).not.toBe(primary));
  });
});
