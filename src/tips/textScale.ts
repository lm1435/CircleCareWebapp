import { useEffect, useState } from 'react';

/**
 * LARGE TEXT (web twin of mobile/src/tips/textScale.ts). From this ratio of the browser's default font size to 16px
 * the tip card's bottom buttons, and the question row's two answers, stack full width. Browser zoom needs no rule here:
 * it narrows the layout, which the width checks already stack.
 */
export const STACK_FONT_SCALE = 1.3;

/** The size class every piece of tip chrome shares: counter, Skip tips, Back and the primary button. Skip is never larger. */
export const TIP_CHROME_TEXT = 'text-sm';

/** The browser's default font size as a multiple of 16px (the root element's computed size). 1 when unreadable. */
export function rootFontScale(): number {
  try {
    const px = Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize);
    return Number.isFinite(px) && px > 0 ? px / 16 : 1;
  } catch {
    return 1;
  }
}

/** Is the text large enough that tip chrome stacks? Re-read on resize (zoom and font changes fire it). */
export function useLargeText(): boolean {
  const [scale, setScale] = useState(rootFontScale);
  useEffect(() => {
    const onChange = (): void => setScale(rootFontScale());
    window.addEventListener('resize', onChange);
    return () => window.removeEventListener('resize', onChange);
  }, []);
  return scale >= STACK_FONT_SCALE;
}
