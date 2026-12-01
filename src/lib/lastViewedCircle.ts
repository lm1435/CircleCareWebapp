/**
 * THE CIRCLE THE PERSON LAST HAD OPEN, for the paywall's "Your circle" hero (1.4.4 build 18, design A).
 *
 * Web twin of mobile's `navigation/lastCircle.ts`: remembered when a circle route renders
 * (`CircleRoute`), forgotten when the person goes back to the circles list (`CirclePickerPage`), so a
 * paywall opened from inside a circle shows THAT circle's people and recipient, and one opened from
 * the list does not guess. In memory only: a circle id is not sensitive, but nothing here needs to
 * outlive the tab, and it can never cross accounts (sign-out reloads the app state).
 */
let remembered: string | null = null;

export function rememberViewedCircle(circleId: string): void {
  if (circleId) remembered = circleId;
}

export function forgetViewedCircle(): void {
  remembered = null;
}

export function peekViewedCircle(): string | null {
  return remembered;
}
