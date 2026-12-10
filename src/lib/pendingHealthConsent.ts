/**
 * 1.4.6: the European health-data consent, parked across the Apple / Google full-page redirect exactly like the
 * terms acceptance (lib/pendingTermsConsent), so /auth/callback can relay `healthDataConsent: true`. Written ONLY
 * when the box was shown and ticked; absent otherwise (never a "false"). sessionStorage, one tab.
 */
const STORAGE_KEY = 'cc_pending_health_consent';

export function setPendingHealthConsent(): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, '1');
  } catch {
    // Storage blocked: the callback sends no health field (the backend treats it as not given).
  }
}

export function consumePendingHealthConsent(): boolean {
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY);
    if (stored === null) return false;
    sessionStorage.removeItem(STORAGE_KEY);
    return stored === '1';
  } catch {
    return false;
  }
}

export function clearPendingHealthConsent(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
