import type { TipContext } from './guides';

/**
 * Module state for the guide that is up (the host screen's context and what it accounts for on top of the page).
 * Kept out of the store because it is not data: it only exists while a guide runs.
 */

/** Dialogs, menus and sheets that count as "something on top". The tip card itself is excluded. */
const COVER_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"], [data-tip-cover]';

export function coverCount(): number {
  const found = new Set<Element>();
  document.querySelectorAll(COVER_SELECTOR).forEach((el) => {
    if (el.closest('[data-tip-card]')) return;
    found.add(el);
  });
  return found.size;
}

const FALLBACK_CTX: TipContext = { canEdit: false, canConfirmDose: false, isSelfCare: false, name: '' };

let runtime: { allowedCovers: number; ctx: TipContext } = { allowedCovers: 0, ctx: FALLBACK_CTX };

export function setActiveRuntime(next: { allowedCovers: number; ctx: TipContext }): void {
  runtime = next;
}

export function getActiveCtx(): TipContext {
  return runtime.ctx;
}

/** Is anything other than this guide's own screen on top right now? */
export function somethingOnTop(): boolean {
  return coverCount() > runtime.allowedCovers;
}
