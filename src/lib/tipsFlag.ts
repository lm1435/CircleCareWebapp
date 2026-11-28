/**
 * The account's resolved "tips on" flag, for analytics. A tiny module of its own so that `lib/analytics` (read by
 * everything) never imports the tips store, and the tips store never needs anything from analytics besides
 * `Analytics` (many suites replace that module wholesale). The tips store registers the getter at load.
 */
let getter: (() => boolean) | null = null;

export function setTipsEnabledGetter(fn: (() => boolean) | null): void {
  getter = fn;
}

export function readTipsEnabled(): boolean {
  try {
    return getter?.() === true;
  } catch {
    return false;
  }
}
