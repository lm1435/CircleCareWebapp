// Pending signup terms consent — survives the full-page OAuth redirect that
// router state cannot (mirrors lib/pendingAuthMethod.ts).
//
// The signup page's OAuth buttons are gated on the required Terms/Privacy
// consent checkbox, but the browser then does a full-page redirect to the
// provider and returns to /auth/callback — where the checkbox state is gone.
// We park the acceptance in sessionStorage so the callback can relay
// `termsAccepted: true` to POST /auth/oauth-session, letting the backend
// record `users.terms_accepted_at` for OAuth signups too.
//
// LoginPage's OAuth buttons set it too (1.4.6): they also create accounts, and
// the line under them says that continuing confirms 18 or older and agrees
// to the Terms of Service and Privacy Policy. The backend only ever fills a NULL terms_accepted_at, never
// overwrites one. Flows that show neither the line nor the checkbox never set it.
//
// sessionStorage (not localStorage): tab-scoped and gone when the tab closes,
// matching the lifetime of "I ticked the checkbox and clicked an OAuth button".
//
// PRIVACY: the stored value is the literal string '1' — no PII.

const STORAGE_KEY = 'cc_pending_terms_consent';
/**
 * 1.4.6 (Fable): the Login page's legal line is NOT a tick. It is parked as 'login' so the callback relays it
 * only for a RETURNING account (fills a NULL, as before); a NEW account records Terms only once its box is
 * ticked on the first run (mobile does the same).
 */
const LOGIN_VALUE = 'login';
export type PendingTermsSource = 'signup' | 'login';

/**
 * Park the checkbox acceptance before handing off to the provider redirect.
 * Safari private mode throws on storage access — degrade to a no-op (the
 * consent simply isn't relayed; the column stays NULL like a legacy signup).
 */
export function setPendingTermsConsent(source: PendingTermsSource = 'signup'): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, source === 'login' ? LOGIN_VALUE : '1');
  } catch {
    // Storage unavailable — degrade silently.
  }
}

/**
 * Read AND clear the pending consent (atomic get-then-clear so a stale value
 * can never be attributed to a later, unrelated sign-in). Returns false when
 * nothing is stored or storage is
 * unavailable.
 */
export function consumePendingTermsConsent(): boolean {
  return consumePendingTermsConsentSource() === 'signup';
}

/** Read AND clear, saying where the acceptance came from: the sign-up box, the Login legal line, or nothing. */
export function consumePendingTermsConsentSource(): PendingTermsSource | null {
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY);
    if (stored === null) return null;
    sessionStorage.removeItem(STORAGE_KEY);
    return stored === '1' ? 'signup' : stored === LOGIN_VALUE ? 'login' : null;
  } catch {
    return null;
  }
}

/**
 * Read WITHOUT clearing: where the parked acceptance came from. The callback uses 'signup' as the marker that the
 * handshake started on the Sign-up page (the first-run account step), now that no usage-data answer is parked.
 */
export function peekPendingTermsConsentSource(): PendingTermsSource | null {
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY);
    return stored === '1' ? 'signup' : stored === LOGIN_VALUE ? 'login' : null;
  } catch {
    return null;
  }
}

/**
 * Drop the parked acceptance without reading it — for the signup paths where
 * the provider handshake never started (the
 * provider handshake never started, so nothing may stay parked for a later sign-in).
 *
 * A leftover would stamp `users.terms_accepted_at` on a later, unrelated
 * sign-in that showed neither the line nor the checkbox.
 */
export function clearPendingTermsConsent(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage unavailable — nothing was stored either, so nothing to clear.
  }
}
