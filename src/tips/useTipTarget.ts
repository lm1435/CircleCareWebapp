import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { TipTargetId } from './guides';
import { findTipTarget, measureElement, type Rect } from './targets';
import { clampRadius, FIELD_RADIUS, GROUP_MAX_RADIUS, parseRadiusPx } from './plate';

export interface TipTargetState {
  el: HTMLElement | null;
  /** Viewport coordinates; null = the control is not on screen right now (the overlay waits, then drops the tip). */
  rect: Rect | null;
  /** The control's own computed border radius in px (pill buttons report a large one; clamped to half the shorter side). */
  radius: number;
  /** The control has stopped moving (after the scroll-into-view): only then is a plate drawn. */
  settled: boolean;
  /** At settle time the element at the control's centre is the control (or inside it): nothing covers it. */
  reachable: boolean;
  /** Extra px of clear space the window needs below the control (an underline / divider on its bottom edge). */
  extraBottom: number;
  viewport: { width: number; height: number };
}

function viewportSize(): { width: number; height: number } {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  return {
    width: Math.round(vv?.width ?? window.innerWidth),
    height: Math.round(vv?.height ?? window.innerHeight),
  };
}

/**
 * The radius the plate must follow. The control's own computed radius; a wrapper that is square (a field wrapper, a
 * list) borrows the radius of its first real control inside (an input, a button, a tab), so a text field gets a
 * field-shaped plate instead of a square one.
 */
function controlRadius(el: HTMLElement, rect: Rect): number {
  const own = parseRadiusPx(window.getComputedStyle(el).borderTopLeftRadius);
  let radius = own;
  if (radius === 0) {
    const inner = el.querySelector<HTMLElement>('input, select, textarea, button, [role="tab"], a[href]');
    if (inner) radius = parseRadiusPx(window.getComputedStyle(inner).borderTopLeftRadius);
  }
  if (radius === 0) radius = FIELD_RADIUS;
  // A multi-row group (a sidebar group of links) is never an oval: at most the card radius.
  if (rect.height > 80) radius = Math.min(radius, GROUP_MAX_RADIUS);
  return clampRadius(radius, rect.width, rect.height);
}

/**
 * Does the control draw an underline or a divider ON its bottom edge (the Day / Week / Month control's active underline
 * and rule)? Then the window leaves extra clear space below it so the line is never crowded or clipped by the outline.
 */
export const UNDERLINE_CLEARANCE = 6;
function bottomLineClearance(el: HTMLElement, rect: Rect): number {
  const bottom = rect.y + rect.height;
  const nodes: HTMLElement[] = [el, ...Array.from(el.querySelectorAll<HTMLElement>('*')).slice(0, 200)];
  for (const n of nodes) {
    const r = n.getBoundingClientRect();
    if (r.width <= 0 || Math.abs(r.bottom - bottom) > 4) continue;
    const cs = window.getComputedStyle(n);
    const hasRule = Number.parseFloat(cs.borderBottomWidth) > 0 && cs.borderBottomStyle !== 'none' && cs.borderBottomStyle !== 'hidden';
    const isBar = r.height > 0 && r.height <= 4 && r.width >= 12;
    if (hasRule || isBar) return UNDERLINE_CLEARANCE;
  }
  return 0;
}

/** The element at the control's centre is the control (or inside it): nothing covers it. */
function isReachable(el: HTMLElement, rect: Rect): boolean {
  if (typeof document.elementFromPoint !== 'function') return true;
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  // Still outside the visible viewport after the scroll-into-view (a locked or clipped container): not reachable, so the
  // tip is dropped instead of waited on.
  if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return false;
  // The tip's OWN layers (veil, blocker, card of this or the previous tip) are never "something covering the
  // control": skip every node inside the overlay and judge the first real element under them.
  const stack =
    typeof document.elementsFromPoint === 'function'
      ? document.elementsFromPoint(x, y)
      : [document.elementFromPoint(x, y)].filter((n): n is Element => !!n);
  const hit = stack.find((n) => !n.closest('[data-tip-overlay]'));
  return !hit || hit === el || el.contains(hit);
}

function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

/**
 * Finds the control a tip points at and keeps its box current. Re-measured on: window resize (which is also
 * what browser zoom and rotation fire), any scroll (capture, so scrolling the modal panel counts), the visual
 * viewport (pinch zoom, on-screen keyboard), ResizeObserver on the control and the body (layout changes, font
 * size changes), a font-load event, and a slow interval as the safety net for animations and late layout.
 * jsdom has no layout, so the geometry itself is only provable in a real browser.
 */
/**
 * How much of the top and bottom of the viewport is covered by sticky / fixed chrome that does not contain the
 * control (the app header, a dialog's header or footer, the fixed bottom bar). The control is scrolled into the free
 * area between them.
 */
function obstructions(el: HTMLElement): { top: number; bottom: number } {
  const vh = window.innerHeight;
  let top = 0;
  let bottom = 0;
  document.querySelectorAll<HTMLElement>('header, [data-modal-footer], [data-testid="floating-nav"]').forEach((c) => {
    if (c.contains(el)) return;
    const pos = window.getComputedStyle(c).position;
    if (pos !== 'fixed' && pos !== 'sticky') return;
    const r = c.getBoundingClientRect();
    if (r.height <= 0) return;
    if (r.top < vh / 2) top = Math.max(top, r.bottom);
    else bottom = Math.max(bottom, vh - r.top);
  });
  return { top, bottom };
}

export function useTipTarget(id: TipTargetId | null, stepKey: string): TipTargetState {
  const [state, setState] = useState<TipTargetState>(() => ({
    el: null,
    rect: null,
    radius: 0,
    settled: false,
    reachable: true,
    extraBottom: 0,
    viewport: viewportSize(),
  }));
  const elRef = useRef<HTMLElement | null>(null);
  const elRectRef = useRef<Rect | null>(null);

  const measure = useCallback(() => {
    if (!id) return;
    // Keep the element while it is still on screen; look again when it is gone.
    let el = elRef.current;
    if (!el || !el.isConnected || measureElement(el) === null) el = findTipTarget(id);
    elRef.current = el;
    const rect = measureElement(el);
    const viewport = viewportSize();
    const radius = rect && el ? controlRadius(el, rect) : 0;
    const extraBottom = rect && el ? bottomLineClearance(el, rect) : 0;
    if (!sameRect(elRectRef.current, rect)) {
      elRectRef.current = rect;
      changedAt.current = Date.now();
    }
    setState((prev) =>
      prev.el === el &&
      sameRect(prev.rect, rect) &&
      prev.radius === radius &&
      prev.extraBottom === extraBottom &&
      prev.viewport.width === viewport.width &&
      prev.viewport.height === viewport.height
        ? prev
        : { ...prev, el, rect, radius, extraBottom, viewport, settled: prev.settled }
    );
  }, [id]);

  // A new tip: forget the old control, bring the new one into the area BETWEEN the sticky header / dialog header and
  // the fixed bottom bar / dialog footer, then wait for the scroll to settle before anything is drawn.
  const changedAt = useRef(Date.now());
  useLayoutEffect(() => {
    elRef.current = null;
    changedAt.current = Date.now();
    setState((prev) => ({ ...prev, settled: false, reachable: true }));
    measure();
    const el = elRef.current as HTMLElement | null;
    let restore: (() => void) | null = null;
    const before = el ? el.getBoundingClientRect() : null;
    if (el && typeof el.scrollIntoView === 'function') {
      const { top, bottom } = obstructions(el);
      const prevTop = el.style.scrollMarginTop;
      const prevBottom = el.style.scrollMarginBottom;
      el.style.scrollMarginTop = `${top + 8}px`;
      el.style.scrollMarginBottom = `${bottom + 8}px`;
      restore = () => {
        el.style.scrollMarginTop = prevTop;
        el.style.scrollMarginBottom = prevBottom;
      };
      // INSTANT, not `auto`: the page sets `scroll-behavior: smooth` on <html>, which turns `auto` into an animation, so the
      // "did it scroll?" check below saw no movement, judged the old (off-screen) box and dropped the tip: a target below
      // the fold (a banner pushing Today down) was skipped. An instant jump moves it before the first measure.
      el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' as ScrollBehavior });
    }
    // Already in the clear area (nothing scrolled): settled at once, so Next never blanks the card.
    if (el && before) {
      const after = el.getBoundingClientRect();
      if (Math.abs(after.top - before.top) < 0.5 && Math.abs(after.left - before.left) < 0.5) {
        const rect = measureElement(el);
        if (rect) {
          setState((prev) => ({ ...prev, el, rect, settled: true, reachable: isReachable(el, rect) }));
        }
      }
    }
    return () => restore?.();
  }, [id, stepKey, measure]);

  // Settled = the box has not changed for 180ms. Then, and only then, check that nothing covers the control.
  useEffect(() => {
    if (!id) return;
    const timer = window.setInterval(() => {
      setState((prev) => {
        if (prev.settled || !prev.el || !prev.rect) return prev;
        if (Date.now() - changedAt.current < 180) return prev;
        return { ...prev, settled: true, reachable: isReachable(prev.el, prev.rect) };
      });
    }, 60);
    return () => window.clearInterval(timer);
  }, [id, stepKey]);

  useEffect(() => {
    if (!id) return;
    const onChange = (): void => measure();
    window.addEventListener('resize', onChange);
    window.addEventListener('scroll', onChange, true);
    window.visualViewport?.addEventListener('resize', onChange);
    window.visualViewport?.addEventListener('scroll', onChange);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onChange);
      ro.observe(document.body);
      if (elRef.current) ro.observe(elRef.current);
    }
    void document.fonts?.ready.then(onChange);
    const timer = window.setInterval(onChange, 400);
    return () => {
      window.removeEventListener('resize', onChange);
      window.removeEventListener('scroll', onChange, true);
      window.visualViewport?.removeEventListener('resize', onChange);
      window.visualViewport?.removeEventListener('scroll', onChange);
      ro?.disconnect();
      window.clearInterval(timer);
    };
  }, [id, stepKey, measure]);

  return state;
}
