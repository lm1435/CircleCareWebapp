/**
 * RETURN TO WHERE THEY WERE. A guide scrolls the page or the dialog panel to bring each control into view. When it
 * ends (Done, Skip tips, Escape, an interruption) and the person stays on the same screen, the scroll positions
 * recorded when it STARTED are put back (smoothly unless `prefers-reduced-motion`; the add form returns to the
 * top). NOT when the person used the lifted control (`acted`), and not after navigation (the page is another one).
 *
 * Lives in the tips layer so every host gets it. Positions are kept in module state only while a guide runs.
 */

type Saved = { el: Element | Window; top: number };

let saved: Saved[] = [];

function scrollsY(el: Element): boolean {
  try {
    const oy = window.getComputedStyle(el).overflowY;
    return (oy === 'auto' || oy === 'scroll' || oy === 'overlay') && el.scrollHeight > el.clientHeight;
  } catch {
    return false;
  }
}

/** Remember the window and every scrolling ancestor of the given tip targets (usually the dialog panel). */
export function recordScroll(targets: Array<Element | null | undefined>): void {
  const seen = new Set<Element>();
  const out: Saved[] = [{ el: window, top: window.scrollY }];
  for (const target of targets) {
    for (let el: Element | null = target ?? null; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (scrollsY(el)) out.push({ el, top: el.scrollTop });
    }
  }
  saved = out;
}

export function forgetScroll(): void {
  saved = [];
}

function reducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** Put the recorded offsets back (skipping anything that left the page), then forget them. */
export function restoreScroll(): void {
  const list = saved;
  saved = [];
  const behavior: ScrollBehavior = reducedMotion() ? 'auto' : 'smooth';
  for (const { el, top } of list) {
    if (el instanceof Window) {
      if (Math.abs(window.scrollY - top) > 1 && typeof window.scrollTo === 'function') window.scrollTo({ top, behavior });
      continue;
    }
    if (!el.isConnected) continue;
    if (Math.abs(el.scrollTop - top) <= 1) continue;
    if (typeof el.scrollTo === 'function') el.scrollTo({ top, behavior });
    else el.scrollTop = top;
  }
}
