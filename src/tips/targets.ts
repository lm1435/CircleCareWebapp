import type { TipTargetId } from './guides';

/**
 * Where each tip target lives on the page. WEB DESIGN: a control opts in with `{...tipTargetProps(id)}`
 * (a `data-tip-target` attribute), so no ref plumbing and no wrapper element changes any layout. The overlay
 * finds it with a DOM query and measures it with getBoundingClientRect (hooks: useTipTarget in TipOverlay).
 *
 * The navigation renders BOTH the desktop sidebar and the phone bottom bar (one is `display: none` by CSS), so
 * an id can match two elements: the one that is laid out (a real box) and enabled wins.
 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const TIP_TARGET_ATTR = 'data-tip-target';

export const TIP_FIELD_ATTR = 'data-tip-field';

/**
 * `field: true` on a WRAPPER that holds a label and one input: the tip points at the INPUT itself (so the plate wraps
 * the field, not the label above it). Same on every form and on mobile.
 */
export function tipTargetProps(
  id: TipTargetId,
  opts: { field?: boolean } = {}
): { 'data-tip-target': TipTargetId; 'data-tip-field'?: '' } {
  return {
    [TIP_TARGET_ATTR]: id,
    ...(opts.field ? { [TIP_FIELD_ATTR]: '' } : {}),
  } as { 'data-tip-target': TipTargetId; 'data-tip-field'?: '' };
}

function resolveField(el: HTMLElement): HTMLElement {
  if (!el.hasAttribute(TIP_FIELD_ATTR)) return el;
  const input = el.querySelector<HTMLElement>('input:not([type="hidden"]), textarea, select');
  if (!input) return el;
  // The VISIBLE field is often a bordered box around the bare input (padding, icon slots, a suffix button): the window
  // goes around that box, the nearest ancestor inside the wrapper that draws a border.
  let box: HTMLElement = input;
  for (let n: HTMLElement | null = input; n && n !== el; n = n.parentElement) {
    const cs = window.getComputedStyle(n);
    if (Number.parseFloat(cs.borderTopWidth) > 0 && Number.parseFloat(cs.borderLeftWidth) > 0) {
      box = n;
      break;
    }
  }
  return box;
}

function isDisabled(el: HTMLElement): boolean {
  return (
    (el as HTMLButtonElement).disabled === true ||
    (el.getAttribute('aria-disabled') === 'true' && !el.hasAttribute('data-tip-allow-disabled')) ||
    el.closest('[inert]') !== null
  );
}

/**
 * A target that exists but is disabled ONLY because its availability is still resolving (Ask while access loads:
 * `data-ai-state="pending"`). The guide's plan waits a moment for it instead of dropping it for good.
 */
export function tipTargetUnresolved(id: TipTargetId, root: ParentNode = document): boolean {
  return root.querySelector(`[${TIP_TARGET_ATTR}="${id}"][data-ai-state="pending"]`) !== null;
}

/** The element a tip points at: laid out (non-empty box), not hidden, not disabled. null = not on screen. */
export function findTipTarget(id: TipTargetId, root: ParentNode = document): HTMLElement | null {
  const nodes = root.querySelectorAll<HTMLElement>(`[${TIP_TARGET_ATTR}="${id}"]`);
  for (const node of Array.from(nodes)) {
    const el = resolveField(node);
    if (!el.isConnected || isDisabled(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    return el;
  }
  return null;
}

/** Measure in viewport coordinates; null when gone or without size. */
export function measureElement(el: HTMLElement | null): Rect | null {
  if (!el || !el.isConnected) return null;
  const r = el.getBoundingClientRect();
  if (![r.x, r.y, r.width, r.height].every(Number.isFinite) || r.width <= 0 || r.height <= 0) return null;
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}
