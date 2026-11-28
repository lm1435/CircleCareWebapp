import { isCompleteJoinCode } from '@/lib/joinCode';
import { PLAY_STORE_URL } from '@/lib/storeLinks';

/**
 * APP FIRST (owner decision 2026-11-28): on a phone or tablet the web app is the secondary path; people are
 * steered to install the mobile app (push reminders and alerts exist only there).
 */

/** What the person is told, once, wherever the steer appears. */
export const APP_FIRST_REASON_KEY = 'appFirst.reason';

/**
 * The Play Store link for an invite: carries the invite code in the INSTALL REFERRER so the app can prefill it on
 * first launch. The referrer holds the code and NOTHING else (`invite_code=XXXXXXXX`, URL-encoded). A value that is
 * not a complete invite code adds no referrer at all.
 */
export function playStoreUrlFor(inviteCode?: string | null): string {
  const code = (inviteCode ?? '').trim().toUpperCase();
  if (!isCompleteJoinCode(code)) return PLAY_STORE_URL;
  return `${PLAY_STORE_URL}&referrer=${encodeURIComponent(`invite_code=${code}`)}`;
}

/** Opens the app when it is installed (the app registers the `circlecare` scheme). */
export function openAppUrlFor(inviteCode: string): string {
  const code = inviteCode.trim().toUpperCase();
  return isCompleteJoinCode(code) ? `circlecare://invite/${code}` : 'circlecare://';
}

/** What the desktop QR code points at: the site's smart link, which sends a phone to its own store. */
export const APP_QR_TARGET_URL = 'https://circlecare.app/get?s=web_app&c=desktop_qr';

/** A desktop only sees the QR card in the first 14 days of the account. */
export const APP_FIRST_YOUNG_ACCOUNT_MS = 14 * 24 * 60 * 60 * 1000;

export function isYoungAccount(createdAt: string | null | undefined, now = Date.now()): boolean {
  if (typeof createdAt !== 'string') return false;
  const t = Date.parse(createdAt);
  return Number.isFinite(t) && now - t >= 0 && now - t < APP_FIRST_YOUNG_ACCOUNT_MS;
}

// ── The post-join panel's dismissal rule: back at most once a week ──────────────────────────────────────────────

export const APP_FIRST_REPEAT_MS = 7 * 24 * 60 * 60 * 1000;
const KEY_BASE = 'cc:appFirst:dismissedAt';

function key(userId: string | null | undefined): string {
  return `${KEY_BASE}:${userId ?? 'anon'}`;
}

export function readAppFirstDismissedAt(userId: string | null | undefined): number | null {
  try {
    const raw = window.localStorage.getItem(key(userId));
    const n = raw ? Number.parseInt(raw, 10) : NaN;
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export function recordAppFirstDismissed(userId: string | null | undefined, now = Date.now()): void {
  try {
    window.localStorage.setItem(key(userId), String(now));
  } catch {
    // Storage unavailable: the panel hides for this page view only.
  }
}

/** Is the panel due again? Never within a week of the last dismissal. */
export function appFirstPanelDue(dismissedAt: number | null, now = Date.now()): boolean {
  if (dismissedAt === null) return true;
  // A clock set back never brings it back early.
  return now - dismissedAt >= APP_FIRST_REPEAT_MS;
}
