import type { Rect } from './targets';

/**
 * Where the card goes relative to the lifted control. PURE (unit-tested at default and maximum font scale).
 *
 *  - Preferred: BELOW the control, joined by a hairline; else ABOVE it, joined.
 *  - If neither side has room for the card (large text, small phone, control in the middle): the card goes to the
 *    EDGE opposite the control (control in the upper half -> bottom edge, else top edge) with NO hairline, and
 *    never taller than the free space (the card scrolls inside itself beyond that).
 *  - The control is never covered: in the edge case it sits on the other half of the screen.
 */
export interface PlacementInput {
  rect: Rect;
  window: { width: number; height: number };
  insets: { top: number; bottom: number };
  /** The card's natural height (measured; a first guess before layout). */
  cardHeight: number;
  margin?: number;
}

export interface Placement {
  mode: 'below' | 'above' | 'edge-top' | 'edge-bottom';
  /** Card top in window coordinates. */
  top: number;
  /** The card's maximum height here (it scrolls inside beyond it). */
  maxHeight: number;
  /** The hairline from the control to the card; null in the edge cases. */
  hairline: { x: number; top: number; height: number } | null;
}

// WEB: the plate (tips/plate.ts) already includes the margin, so the placement is computed against the PLATE box.
export const TIP_OUTLINE_PAD = 0;
export const TIP_HAIRLINE = 22;
export const TIP_CARD_MARGIN = 16;

export function computeTipPlacement(p: PlacementInput): Placement {
  const margin = p.margin ?? TIP_CARD_MARGIN;
  const topLimit = p.insets.top + margin;
  const bottomLimit = p.window.height - p.insets.bottom - margin;
  const cardH = Math.max(0, p.cardHeight);
  const rectTop = p.rect.y - TIP_OUTLINE_PAD;
  const rectBottom = p.rect.y + p.rect.height + TIP_OUTLINE_PAD;
  const hx = Math.round(p.rect.x + p.rect.width / 2);

  const belowTop = rectBottom + TIP_HAIRLINE;
  if (belowTop + cardH <= bottomLimit) {
    return {
      mode: 'below',
      top: belowTop,
      maxHeight: bottomLimit - belowTop,
      hairline: { x: hx, top: rectBottom, height: TIP_HAIRLINE },
    };
  }
  const aboveBottom = rectTop - TIP_HAIRLINE;
  if (aboveBottom - cardH >= topLimit) {
    return {
      mode: 'above',
      top: aboveBottom - cardH,
      maxHeight: aboveBottom - topLimit,
      hairline: { x: hx, top: aboveBottom, height: TIP_HAIRLINE },
    };
  }
  const center = p.rect.y + p.rect.height / 2;
  const upperHalf = center < p.window.height / 2;
  // Free space on the far side of the control: the card must fit there without covering it.
  const free = upperHalf ? bottomLimit - Math.max(topLimit, rectBottom + margin) : Math.min(bottomLimit, rectTop - margin) - topLimit;
  const maxHeight = Math.max(120, Math.min(free, bottomLimit - topLimit));
  const height = Math.min(cardH, maxHeight);
  return upperHalf
    ? { mode: 'edge-bottom', top: bottomLimit - height, maxHeight, hairline: null }
    : { mode: 'edge-top', top: topLimit, maxHeight, hairline: null };
}

/** The horizontal band the card should stay inside: the content region that holds the control (the page's <main>, a dialog). */
export interface HBounds {
  left: number;
  right: number;
}

/**
 * The card's left edge. Centred on the control, then kept inside the viewport gutters AND, when the control sits in a
 * content region wide enough for the card (the page's main column, a dialog), inside that region: on a wide page a card
 * for a control near the sidebar no longer hangs over the sidebar, and a form's card stays over the form. A region too
 * narrow for the card (or a control outside any, like the sidebar or the header) uses the viewport. PURE.
 */
export function computeCardLeft(p: {
  rect: Rect;
  cardWidth: number;
  viewportWidth: number;
  bounds?: HBounds | null;
  gutter?: number;
}): number {
  const g = p.gutter ?? TIP_CARD_MARGIN;
  let lo = g;
  let hi = Math.max(lo, p.viewportWidth - g - p.cardWidth);
  if (p.bounds) {
    const bl = Math.max(lo, p.bounds.left + g);
    const bh = Math.min(hi, p.bounds.right - g - p.cardWidth);
    if (bh >= bl) {
      lo = bl;
      hi = bh;
    }
  }
  const center = p.rect.x + p.rect.width / 2;
  return Math.round(Math.min(Math.max(center - p.cardWidth / 2, lo), hi));
}

/** How long the card takes to glide from one tip's place to the next one's. */
export const TIP_MOVE_MS = 220;

/**
 * The offset the card starts from when it moves to the next tip (it then glides to 0,0), or null for no animation: the
 * first tip, no real move, or reduced motion (then the card simply appears in its new place). PURE.
 */
export function cardMoveFrom(
  prev: { left: number; top: number } | null,
  next: { left: number; top: number },
  reducedMotion: boolean
): { dx: number; dy: number } | null {
  if (!prev || reducedMotion) return null;
  const dx = prev.left - next.left;
  const dy = prev.top - next.top;
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return null;
  return { dx, dy };
}
