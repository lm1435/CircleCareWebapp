import { putEmailPreferences, type SignupRegion } from '@/api/users';
import { Analytics, type MarketingConsentPath } from '@/lib/analytics';
import { classifyFailureCode } from '@/lib/apiErrors';

/**
 * The sign-up marketing-consent answer, carried to `PUT /users/me/email-preferences` reliably.
 *
 * ONE WRITE PER NEW ACCOUNT. The answer is queued only where an account was just CREATED (the email signup's
 * 200, or an OAuth exchange that says `is_new_user: true`), under THAT account's user id, and delivered by
 * `flushEmailPreferences(userId)` from `authStore.signIn` / `bootstrap`. So it can never be sent on a sign-in to
 * an existing account (nothing is queued for it), and an entry for account A is never delivered under B (the
 * flush checks the id). It is dropped on sign-out (`clearEmailPreferences`, via clearLocalSession).
 *
 * A FAILED SAVE NEVER BLOCKS AND SHOWS NOTHING. The entry stays in localStorage (booleans and an enum only, no
 * email, no name) and is retried with backoff, again on the next load of that same account (bootstrap), when the
 * tab becomes visible and when the browser comes online. A definite refusal (4xx other than 408/429, so 400 and 401 never loop; 429 and 5xx retry) is
 * dropped: retrying it would never help. After `MAX_ATTEMPTS` or `MAX_AGE_MS` it is dropped too.
 *
 * The OAuth redirect: the answer is parked in sessionStorage before the provider redirect (`setEmailPreferencesIntent`),
 * and AuthCallbackPage turns it into a queued entry only for a new account, consuming it on every outcome.
 */

const QUEUE_KEY = 'cc_email_prefs_pending';
const INTENT_KEY = 'cc_email_prefs_intent';
export const EMAIL_PREFS_RETRY_DELAYS_MS = [5_000, 15_000, 45_000, 120_000] as const;
export const EMAIL_PREFS_MAX_ATTEMPTS = 8;
export const EMAIL_PREFS_MAX_AGE_MS = 14 * 24 * 60 * 60_000;

export interface EmailPreferencesAnswer {
  region: SignupRegion;
  consent: boolean;
  path: MarketingConsentPath;
}

interface Entry extends EmailPreferencesAnswer {
  at: number;
  attempts: number;
}
type QueueMap = Record<string, Entry>;

function isAnswer(v: unknown): v is EmailPreferencesAnswer {
  const o = v as EmailPreferencesAnswer | null;
  return (
    !!o &&
    (o.region === 'europe' || o.region === 'other') &&
    typeof o.consent === 'boolean' &&
    ['email', 'apple', 'google', 'invited'].includes(o.path)
  );
}

function readQueue(): QueueMap {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: QueueMap = {};
    for (const [id, v] of Object.entries(parsed as Record<string, unknown>)) {
      const e = v as Entry;
      if (isAnswer(e) && typeof e.at === 'number' && typeof e.attempts === 'number') out[id] = e;
    }
    return out;
  } catch {
    return {};
  }
}

function writeQueue(map: QueueMap): void {
  try {
    if (Object.keys(map).length === 0) localStorage.removeItem(QUEUE_KEY);
    else localStorage.setItem(QUEUE_KEY, JSON.stringify(map));
  } catch {
    // Storage unavailable: the in-memory attempt below still runs once.
  }
}

/** Queue the answer for a account that was JUST created. Replaces any earlier entry of the same account. */
export function queueEmailPreferencesForSignup(userId: string, answer: EmailPreferencesAnswer): void {
  if (!userId) return;
  revisions.set(userId, (revisions.get(userId) ?? 0) + 1);
  const map = readQueue();
  map[userId] = { ...answer, at: Date.now(), attempts: 0 };
  writeQueue(map);
  memoryFallback.set(userId, map[userId]);
}

/** Bumped by every queued answer: a send for an older one neither drops nor rewrites the newer entry. */
const revisions = new Map<string, number>();

/** Used when localStorage is unavailable, so a signup still sends once from memory. */
const memoryFallback = new Map<string, Entry>();
const inFlight = new Set<string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let listening = false;
/** Bumped by sign-out: a retry sleeping across it must not send. */
let epoch = 0;

export function hasQueuedEmailPreferences(userId: string): boolean {
  return readQueue()[userId] !== undefined || memoryFallback.has(userId);
}

function isDefiniteRefusal(err: unknown): boolean {
  const code = classifyFailureCode(err);
  const m = /^http_(\d{3})$/.exec(code);
  if (m) {
    const s = Number(m[1]);
    return s >= 400 && s < 500 && s !== 408 && s !== 429;
  }
  return ['VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND'].includes(code);
}

function drop(userId: string): void {
  const map = readQueue();
  delete map[userId];
  writeQueue(map);
  memoryFallback.delete(userId);
  const t = timers.get(userId);
  if (t) clearTimeout(t);
  timers.delete(userId);
}

function ensureListeners(getUserId: () => string | null): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  const again = (): void => {
    const id = getUserId();
    if (id) void flushEmailPreferences(id);
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') again();
  });
  window.addEventListener('online', again);
}

/**
 * Deliver this account's queued answer, if it has one. Never throws, never shows anything. Safe to call on
 * every sign-in and bootstrap: with nothing queued for `userId` it does nothing at all.
 */
export async function flushEmailPreferences(userId: string): Promise<void> {
  if (!userId || inFlight.has(userId)) return;
  const entry = readQueue()[userId] ?? memoryFallback.get(userId);
  if (!entry) return;
  ensureListeners(() => currentUserId);
  currentUserId = userId;
  if (Date.now() - entry.at > EMAIL_PREFS_MAX_AGE_MS || entry.attempts >= EMAIL_PREFS_MAX_ATTEMPTS) {
    drop(userId);
    return;
  }
  const t = timers.get(userId);
  if (t) clearTimeout(t);
  timers.delete(userId);
  inFlight.add(userId);
  const startEpoch = epoch;
  const sent = revisions.get(userId) ?? 0;
  const superseded = (): boolean => (revisions.get(userId) ?? 0) !== sent;
  try {
    await putEmailPreferences({ signup_region: entry.region, marketing_consent: entry.consent });
    if (startEpoch !== epoch || superseded()) return;
    drop(userId);
    try {
      Analytics.marketingConsentSet(entry.region, entry.consent, entry.path);
    } catch {
      // analytics never breaks the save
    }
  } catch (err) {
    if (startEpoch !== epoch || superseded()) return;
    if (isDefiniteRefusal(err)) {
      drop(userId);
      return;
    }
    const attempts = entry.attempts + 1;
    const map = readQueue();
    const next = { ...entry, attempts };
    if (map[userId]) {
      map[userId] = next;
      writeQueue(map);
    }
    if (memoryFallback.has(userId)) memoryFallback.set(userId, next);
    const delay = EMAIL_PREFS_RETRY_DELAYS_MS[Math.min(attempts - 1, EMAIL_PREFS_RETRY_DELAYS_MS.length - 1)];
    timers.set(
      userId,
      setTimeout(() => {
        timers.delete(userId);
        if (startEpoch === epoch) void flushEmailPreferences(userId);
      }, delay)
    );
  } finally {
    inFlight.delete(userId);
    // The answer changed while this one was on the wire: send the newest now.
    if (startEpoch === epoch && superseded()) void flushEmailPreferences(userId);
  }
}

let currentUserId: string | null = null;

/** Sign-out: nothing queued may ever be sent for a different account. */
export function clearEmailPreferences(): void {
  epoch += 1;
  currentUserId = null;
  timers.forEach((t) => clearTimeout(t));
  timers.clear();
  memoryFallback.clear();
  try {
    localStorage.removeItem(QUEUE_KEY);
  } catch {
    // nothing stored
  }
  clearEmailPreferencesIntent();
}

// --- The OAuth hand-off: parked before the full-page redirect, consumed by /auth/callback. ---

export function setEmailPreferencesIntent(answer: EmailPreferencesAnswer): void {
  try {
    sessionStorage.setItem(INTENT_KEY, JSON.stringify(answer));
  } catch {
    // Storage unavailable: the answer is not relayed (nothing is sent for this account).
  }
}

/** Read AND clear, so a stale answer can never be attributed to a later, unrelated sign-in. */
export function consumeEmailPreferencesIntent(): EmailPreferencesAnswer | null {
  try {
    const raw = sessionStorage.getItem(INTENT_KEY);
    if (raw === null) return null;
    sessionStorage.removeItem(INTENT_KEY);
    const parsed = JSON.parse(raw) as unknown;
    return isAnswer(parsed) ? { region: parsed.region, consent: parsed.consent, path: parsed.path } : null;
  } catch {
    return null;
  }
}

export function clearEmailPreferencesIntent(): void {
  try {
    sessionStorage.removeItem(INTENT_KEY);
  } catch {
    // nothing stored
  }
}
