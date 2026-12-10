/**
 * Two things the signed-in first run remembers for the life of the page (memory only, keyed by account id).
 *
 *  - An account CREATED from the login page (Apple/Google) never saw the sign-up page's REQUIRED 18+/Terms box
 *    (and, in Europe, the health box), so the no-circle "Who are you caring for?" asks them. The ask also survives
 *    a closed tab: account id + provider (no personal data) sit in localStorage under `cc.termsAskPending` until the
 *    boxes are recorded, the user signs out, or a different account signs in (mobile: `terms_ask_pending`).
 *  - Back on "Who are you caring for?" leads to the empty circle list and stays there until a reload.
 *
 * Mobile twin: store/newAccountAskStore.ts.
 */
export interface NewAccountAsk {
  userId: string;
  provider: 'apple' | 'google';
}

export const TERMS_ASK_PENDING_KEY = 'cc.termsAskPending';

let ask: NewAccountAsk | null = null;
const dismissed = new Set<string>();

function readPersisted(): NewAccountAsk | null {
  try {
    const raw = localStorage.getItem(TERMS_ASK_PENDING_KEY);
    if (!raw) return null;
    const at = raw.lastIndexOf(':');
    const userId = raw.slice(0, at);
    const provider = raw.slice(at + 1);
    if (at <= 0 || (provider !== 'apple' && provider !== 'google')) return null;
    return { userId, provider };
  } catch {
    return null;
  }
}

export function setNewAccountAsk(next: NewAccountAsk): void {
  ask = next;
  try {
    localStorage.setItem(TERMS_ASK_PENDING_KEY, `${next.userId}:${next.provider}`);
  } catch {
    // Storage blocked: the ask still holds for this page.
  }
}

/** The pending ask for this account, from memory or (after a closed tab) from storage. Another account's is cleared. */
export function newAccountAskFor(userId: string | undefined): NewAccountAsk | null {
  if (!userId) return null;
  if (ask && ask.userId === userId) return ask;
  const stored = readPersisted();
  if (stored && stored.userId === userId) {
    ask = stored;
    return stored;
  }
  if (stored || ask) clearNewAccountAsk();
  return null;
}

/** The boxes were recorded, or the user signed out: forget the ask (memory and storage). */
export function clearNewAccountAsk(): void {
  ask = null;
  try {
    localStorage.removeItem(TERMS_ASK_PENDING_KEY);
  } catch {
    // ignore
  }
}

export function dismissFirstRunWho(userId: string): void {
  dismissed.add(userId);
}

export function undismissFirstRunWho(userId: string): void {
  dismissed.delete(userId);
}

export function isFirstRunWhoDismissed(userId: string): boolean {
  return dismissed.has(userId);
}

/** Tests only. */
export function resetNewAccountAskForTests(): void {
  clearNewAccountAsk();
  dismissed.clear();
}

/** Tests only: drop the in-memory copy, as a closed tab would, keeping storage. */
export function forgetNewAccountAskMemoryForTests(): void {
  ask = null;
}
