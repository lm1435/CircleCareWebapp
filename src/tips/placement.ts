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

/** Is the control (mostly) on screen? Off screen = the guide pauses until it returns. */
export function isRectVisible(rect: Rect, window: { width: number; height: number }, insets: { top: number; bottom: number }): boolean {
  const visibleH = Math.min(rect.y + rect.height, window.height - insets.bottom) - Math.max(rect.y, insets.top);
  const visibleW = Math.min(rect.x + rect.width, window.width) - Math.max(rect.x, 0);
  return visibleH >= rect.height * 0.6 && visibleW >= rect.width * 0.6;
}
