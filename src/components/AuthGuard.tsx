import type { ReactElement, ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { BootScreen } from '@/components/BootScreen';
import { useAuth } from '@/hooks/useAuth';
import { hasSignedInBefore } from '@/lib/signedInBefore';
import { newAccountAskFor } from '@/lib/newAccountAsk';

export interface AuthGuardProps {
  children: ReactNode;
}

/**
 * Guards authenticated routes (Task 10).
 *
 * NOTE: the boot-time silent cookie refresh (`authStore.bootstrap()`) is kicked
 * off ONCE at app level in src/App.tsx — this guard only renders the resolution
 * states:
 * - while bootstrapping: the branded BootScreen (no flash of the login page)
 * - unauthenticated: redirect to /login, preserving the intended location in
 *   router state so LoginPage can return the user after sign-in
 * - authenticated: children
 */
/**
 * 1.4.6 landing (contract "Signed-in-before flag"): a visitor who never signed in on this browser and opened the
 * app itself (`/` or `/circles`) gets the new first run's landing (/welcome); someone signed in here before, and
 * every deep link (an email link, a circle page: the visitor has an account), gets Sign in. /welcome forwards the
 * intended location to Sign in through "I already have an account".
 */
export function signedOutLanding(pathname: string): '/welcome' | '/login' {
  if (hasSignedInBefore()) return '/login';
  return pathname === '/' || pathname === '/circles' ? '/welcome' : '/login';
}

export function AuthGuard({ children }: AuthGuardProps): ReactElement {
  const { isAuthenticated, isBootstrapping, user } = useAuth();
  const location = useLocation();

  if (isBootstrapping) {
    return <BootScreen />;
  }

  if (!isAuthenticated) {
    return (
      <Navigate to={signedOutLanding(location.pathname)} replace state={{ from: location }} />
    );
  }

  // 1.4.6 (Fable): an account created from the Login page answers the required 18+/Terms (and European health)
  // boxes before anything else. They live on the first run's "Who are you caring for?" (/circles); every other
  // signed-in route leads there until they are recorded. Sign out stays in the account menu.
  if (newAccountAskFor(user?.id) !== null && location.pathname !== '/circles') {
    return <Navigate to="/circles" replace />;
  }

  return <>{children}</>;
}
