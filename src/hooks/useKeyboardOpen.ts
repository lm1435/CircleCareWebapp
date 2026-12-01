import { useEffect, useState } from 'react';
import { COARSE_POINTER_QUERY } from '@/hooks/useCoarsePointer';

/**
 * `true` while the phone's on-screen keyboard is up, so fixed bottom chrome (the floating nav pill, the pinned
 * report footer) can step out of the way instead of floating over the form.
 *
 * ALL of these must hold; any one alone is a false positive:
 *   1. A touch device (the primary pointer is coarse). A desktop with a focused input never hides anything.
 *   2. An EDITABLE element has focus (text-like input, textarea, contenteditable). A select, checkbox or button
 *      never summons a keyboard.
 *   3. The visual viewport is clearly shorter than it was before the focus: by at least KEYBOARD_MIN_SHRINK_PX
 *      AND KEYBOARD_MIN_SHRINK_RATIO of the viewport. A collapsing or expanding URL bar moves it by about
 *      50 to 100px; a keyboard takes 250px and more (landscape phones about 160px).
 *
 * The reference height is the visual viewport as measured while nothing editable had focus, so it works both on
 * iOS (the layout viewport keeps its height under the keyboard) and on Android Chrome versions that resize the
 * layout viewport with it. A width change (rotation) re-baselines.
 */
export const KEYBOARD_MIN_SHRINK_PX = 140;
export const KEYBOARD_MIN_SHRINK_RATIO = 0.18;

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

export function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has(el.type) && !el.readOnly && !el.disabled;
  }
  return el instanceof HTMLElement && el.isContentEditable === true;
}

function isTouchDevice(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(COARSE_POINTER_QUERY).matches;
}

export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let baseline = vv.height;
    let baselineWidth = vv.width;

    const measure = (): void => {
      const editable = isEditableElement(document.activeElement);
      if (!editable || vv.width !== baselineWidth) {
        baseline = vv.height;
        baselineWidth = vv.width;
      }
      const shrink = baseline - vv.height;
      const next =
        editable &&
        isTouchDevice() &&
        shrink >= KEYBOARD_MIN_SHRINK_PX &&
        shrink >= baseline * KEYBOARD_MIN_SHRINK_RATIO;
      setOpen((prev) => (prev === next ? prev : next));
    };

    vv.addEventListener('resize', measure);
    document.addEventListener('focusin', measure);
    document.addEventListener('focusout', measure);
    // focusout fires before the next element is focused: re-read once the focus has settled.
    const onFocusOut = (): void => {
      window.setTimeout(measure, 0);
    };
    document.addEventListener('focusout', onFocusOut);
    return () => {
      vv.removeEventListener('resize', measure);
      document.removeEventListener('focusin', measure);
      document.removeEventListener('focusout', measure);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  return open;
}
