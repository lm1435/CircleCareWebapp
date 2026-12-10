/**
 * "SIGNED IN HERE BEFORE" (1.4.6 onboarding, contract "Signed-in-before flag"). One boolean in localStorage,
 * `cc.signedInBefore` = '1'. Set on every sign-in and session restore; it SURVIVES sign-out (the landing for a
 * returning person is Sign in, not the new first run) and is removed only when the account is deleted. It holds no
 * personal data: no id, no email. Mobile twin: AsyncStorage `circlecare_install:signedInBefore`.
 *
 * It can be missing (another browser, cleared storage), which is why the new landing keeps "I already have an
 * account". Every storage touch is wrapped: a failure reads as "never signed in here".
 */
export const SIGNED_IN_BEFORE_KEY = 'cc.signedInBefore';

export function markSignedInBefore(): void {
  try {
    window.localStorage.setItem(SIGNED_IN_BEFORE_KEY, '1');
  } catch {
    // Storage blocked: the new landing shows, and it links to Sign in.
  }
}

export function hasSignedInBefore(): boolean {
  try {
    return window.localStorage.getItem(SIGNED_IN_BEFORE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Account deletion only. Sign-out keeps it. */
export function clearSignedInBefore(): void {
  try {
    window.localStorage.removeItem(SIGNED_IN_BEFORE_KEY);
  } catch {
    // Nothing to do.
  }
}
