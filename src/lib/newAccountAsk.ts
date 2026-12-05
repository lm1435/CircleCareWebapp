/**
 * Two things the signed-in first run remembers for the life of the page (memory only, keyed by account id).
 *
 *  - An account CREATED from the login page was never shown the sign-up page's two optional consent boxes,
 *    so the first run shows them once. A reload leaves both unticked (the recorded default).
 *  - Back on "Who are you caring for?" leads to the empty circle list and stays there until a reload.
 *
 * Mobile twin: store/newAccountAskStore.ts.
 */
export interface NewAccountAsk {
  userId: string;
  provider: 'apple' | 'google';
}

let ask: NewAccountAsk | null = null;
const dismissed = new Set<string>();

export function setNewAccountAsk(next: NewAccountAsk): void {
  ask = next;
}

export function newAccountAskFor(userId: string | undefined): NewAccountAsk | null {
  return ask && ask.userId === userId ? ask : null;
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
  ask = null;
  dismissed.clear();
}
