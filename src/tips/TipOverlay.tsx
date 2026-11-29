import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui';
import { cardButtonsStacked, tipCopyKeys } from './guides';
import { computeTipPlacement } from './placement';
import { computePlate, cornerRadii, hairlineX, veilPath } from './plate';
import { useTipsStore, announceTip, dropCurrentTip, dropUnfindableFrom, finishGuide, nextTip, prevTip } from './tipsStore';
import { getActiveCtx } from './tipsRuntime';
import { useTipTarget } from './useTipTarget';

/**
 * LOOK B, "paper card" (docs/mocks-144/first-item-required/06-tips-paper-card.png), drawn in a portal.
 *
 * HOW THE LIFT WORKS: the page is faded (no blur) by ONE tint layer with a rounded cut-out (the plate: the control's box
 * plus an even 6px margin, radius = the control's own radius + margin). The control itself is never moved, re-parented or re-styled, so it keeps
 * its place, its stacking, its focus and its real click handler; a click on it simply passes through the hole.
 * Around the hole: a 1.5px ink outline, a 1.5px ink hairline down to the card, and the card with the same 1.5px ink border.
 *
 * THEMING: tint = the page colour at 90%, outline, hairline AND card border = the one ink colour at 1.5px, card =
 * the `tip-card` token (white in light; in dark one step lighter than the card surface). Forced colours: the veil goes opaque Canvas, the outline and
 * card use system colours, so the card and the target outline still show.
 *
 * KEYBOARD: while a tip is up, Tab cycles the lifted control (and its inner controls) and the card's buttons
 * (Next, Back, Skip) only; Escape is the previous tip, or Skip on the first; focus lands on the card (announced "Tip, 1 of 3") and returns afterwards.
 * Clicking (or typing in) the lifted control performs it and ends the guide as `acted`.
 */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// FADE ONLY (owner 2026-11-28, "fade it"): ONE tint in the theme's page colour, no blur anywhere, so Chromium and WebKit
// look the same. Strong enough that the page clearly recedes, light enough that it stays faintly visible.
const TINT = 'fixed bg-bg/90 motion-safe:animate-fade-in forced-colors:bg-[Canvas]';

/** How long a tip's control may take to be found, scrolled into view and settled before it is skipped. */
const TARGET_WAIT_MS = 2500;

export function TipOverlay(): ReactElement | null {
  const { t } = useTranslation('common');
  const active = useTipsStore((s) => s.active);
  const step = active ? active.steps[active.index] : undefined;
  // The step's id is part of the key: after a dropped tip the same index holds the NEXT tip, which needs its own timer.
  const stepKey = active ? `${active.guide}:${active.index}:${step?.id ?? ''}` : '';
  const { el, rect, radius, extraBottom, settled, reachable, viewport } = useTipTarget(step?.target ?? null, stepKey);
  const cardRef = useRef<HTMLDivElement>(null);
  const cardBodyRef = useRef<HTMLDivElement>(null);
  const cardButtonsRef = useRef<HTMLDivElement>(null);
  const [cardHeight, setCardHeight] = useState(160);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const endedActedRef = useRef(false);
  const modeRef = useRef<'below' | 'above' | 'edge-top' | 'edge-bottom'>('below');

  // Remember where focus was when the guide opened; give it back when it ends (not after `acted`: focus is
  // on the control the person just used).
  useEffect(() => {
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null;
    endedActedRef.current = false;
    return () => {
      const back = returnFocusRef.current;
      if (!endedActedRef.current && back && back.isConnected) back.focus({ preventScroll: true });
    };
  }, []);

  // Focus the card on every tip so a screen reader announces its label.
  useEffect(() => {
    if (rect && settled && reachable) cardRef.current?.focus({ preventScroll: true });
    // Re-focus when the card first appears for this tip (settled), not on every move.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepKey, settled && reachable]);

  // A control that is covered, or could not be brought into a clear area, is never pointed at: the tip is dropped
  // (the count adjusts) rather than drawing a plate over whatever sits there.
  useEffect(() => {
    if (settled && !reachable) dropCurrentTip('target_lost');
    // Not keyed on the step: right after a drop the new step still carries the OLD tip's settled / reachable for one
    // render; reacting to that would drop the next tip unseen. The target hook resets `settled` for the new tip.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled, reachable]);

  // Nothing waits silently: a target that is still not drawn after this long (absent, never laid out, never settling)
  // is skipped and the count adjusts. A tip that needs a scroll draws within about a second; one that does not, at once.
  const drawn = !!(rect && settled && reachable);
  useEffect(() => {
    if (!stepKey || drawn) return;
    // Never drawn for this step: a timeout; drawn before and gone now (the item was completed elsewhere): target lost.
    const timer = window.setTimeout(() => dropUnfindableFrom(wasDrawn.current === stepKey ? 'target_lost' : 'timeout'), TARGET_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [stepKey, drawn]);

  // The tip is actually on screen: announce it (guide started with the first one, tip_shown once per tip).
  const wasDrawn = useRef('');
  useEffect(() => {
    if (!drawn) return;
    wasDrawn.current = stepKey;
    announceTip();
  }, [drawn, stepKey]);

  useLayoutEffect(() => {
    // The card's NATURAL height (its text uncut + its buttons + the 2px border), not the height it was squeezed to.
    const body = cardBodyRef.current;
    const buttons = cardButtonsRef.current;
    const h = body && buttons ? body.scrollHeight + buttons.offsetHeight + 2 : cardRef.current?.offsetHeight;
    if (h && Math.abs(h - cardHeight) > 1) setCardHeight(h);
  });

  // Keyboard: Escape = Skip; Tab trapped in the lifted control + card; typing/clicking in the control = acted.
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        // Back to the previous tip when there is one; Skip on the first.
        if ((useTipsStore.getState().active?.index ?? 0) > 0) prevTip();
        else finishGuide('skipped');
        return;
      }
      if (e.key !== 'Tab') return;
      const card = cardRef.current;
      if (!card) return;
      const inCard = Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE));
      const inTarget = el
        ? (el.matches(FOCUSABLE) ? [el] : []).concat(Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)))
        : [];
      const cardFirst = modeRef.current === 'above' || modeRef.current === 'edge-top';
      const order = cardFirst ? [...inCard, ...inTarget] : [...inTarget, ...inCard];
      if (order.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const idx = order.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey
        ? order[idx <= 0 ? order.length - 1 : idx - 1]
        : order[idx < 0 || idx >= order.length - 1 ? 0 : idx + 1];
      next.focus();
    };
    const onActed = (e: Event): void => {
      const target = e.target as Node | null;
      if (el && target && el.contains(target)) {
        endedActedRef.current = true;
        finishGuide('acted');
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('click', onActed, true);
    document.addEventListener('input', onActed, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('click', onActed, true);
      document.removeEventListener('input', onActed, true);
    };
    // The placement mode is read through modeRef so the listener is attached once per guide.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active !== null, el]);

  // THE PLATE (tips/plate.ts): one rounded shape around the control; the card is placed against it.
  const geo = rect ? computePlate({ rect, radius, viewport, extraBottom }) : null;
  const placement =
    geo && step
      ? computeTipPlacement({
          rect: { x: geo.plate.x, y: geo.plate.y, width: geo.plate.width, height: geo.plate.height },
          window: viewport,
          insets: { top: 0, bottom: 0 },
          cardHeight,
        })
      : null;
  modeRef.current = placement?.mode ?? 'below';

  if (!active || !step) return null;
  // Between tips (the next control is being scrolled into view, measured or checked) the overlay NEVER drops: the same
  // tint and a full-screen click blocker stay, so the page never looks idle or clickable. Only the card waits.
  if (!rect || !geo || !placement || !settled || !reachable) {
    return createPortal(
      <div className="pointer-events-none fixed inset-0 z-[60]" data-tip-overlay data-tip-guide={active.guide} data-tip-waiting="">
        {/* Between tips assistive technology hears something short instead of silence. */}
        <p role="status" aria-live="polite" className="sr-only">
          {t('tips.loading')}
        </p>
        <div className={TINT.replace('motion-safe:animate-fade-in', '')} style={{ left: 0, top: 0, width: viewport.width, height: viewport.height }} />
        <div aria-hidden="true" className="pointer-events-auto fixed left-0 top-0" style={{ width: viewport.width, height: viewport.height }} />
      </div>,
      document.body
    );
  }

  const ctx = getActiveCtx();
  const keys = tipCopyKeys(step, ctx, el?.getAttribute('data-tip-state') === 'no_time' ? 'no_time' : null);
  const total = active.steps.length;
  const index = active.index + 1;
  const last = active.index >= total - 1;

  const { plate } = geo;
  const cardWidth = Math.min(360, viewport.width - 32);
  const center = rect.x + rect.width / 2;
  const cardLeft = Math.round(Math.min(Math.max(center - cardWidth / 2, 16), viewport.width - 16 - cardWidth));
  // The hairline starts at the plate's edge, centred on the control (never on a corner curve).
  const hairX = hairlineX(plate, center);
  // The click blocker: one invisible full-viewport layer whose hit area is the viewport MINUS the rounded window
  // (clip-path also clips hit-testing), so a click inside the window reaches the control and a click anywhere else,
  // the four corner slivers included, is swallowed.
  const blockerClip = `path(evenodd, '${veilPath(viewport, plate)}')`;

  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[60]" data-tip-overlay data-tip-guide={active.guide} data-tip-target-id={step.target}>
      <div
        className={TINT}
        data-testid="tip-veil"
        data-veil-path={veilPath(viewport, plate)}
        style={{
          left: 0,
          top: 0,
          width: viewport.width,
          height: viewport.height,
          pointerEvents: 'none',
          clipPath: blockerClip,
          WebkitClipPath: blockerClip,
        }}
      />
      <div
        aria-hidden="true"
        data-testid="tip-blocker"
        className="pointer-events-auto fixed left-0 top-0"
        style={{ width: viewport.width, height: viewport.height, clipPath: blockerClip, WebkitClipPath: blockerClip }}
      />
      {/* The window's ink outline, exactly on the rounded rectangle. No fill: the page shows through unchanged. */}
      <div
        aria-hidden="true"
        data-testid="tip-outline"
        data-plate={`${plate.x},${plate.y},${plate.width},${plate.height},r${plate.radius}`}
        className="pointer-events-none fixed box-border border-[1.5px] border-solid border-ink forced-colors:border-[Highlight]"
        style={{ left: plate.x, top: plate.y, width: plate.width, height: plate.height, borderRadius: cornerRadii(plate) }}
      />
      {placement.hairline && (
        <div
          aria-hidden="true"
          data-testid="tip-hairline"
          className="pointer-events-none fixed w-[1.5px] bg-ink forced-colors:bg-[CanvasText]"
          style={{ left: hairX - 0.75, top: placement.hairline.top, height: placement.hairline.height }}
        />
      )}
      <div
        ref={cardRef}
        role="region"
        tabIndex={-1}
        data-tip-card
        data-testid="tip-card"
        aria-label={t('tips.a11y.card', { index, total })}
        className="pointer-events-auto fixed flex flex-col overflow-hidden rounded-2xl border-[1.5px] border-ink bg-tip-card shadow-md outline-none! focus-visible:outline-none! forced-colors:border-[CanvasText] forced-colors:bg-[Canvas] motion-safe:animate-fade-in"
        style={{ left: cardLeft, top: placement.top, width: cardWidth, maxHeight: placement.maxHeight }}
      >
        {/* The text scrolls inside the card when the screen is too short (200% zoom, large text); the buttons below it
            never scroll away. */}
        <div ref={cardBodyRef} className="min-h-0 overflow-y-auto px-4 pb-1 pt-4" data-testid="tip-card-body">
          <p className="m-0 pr-24 text-sm text-ink-3" data-testid="tip-progress">
            {t('tips.progress', { index, total })}
          </p>
          <p className="m-0 mt-1 text-lg font-semibold text-ink" data-testid="tip-title">
            {t(keys.titleKey)}
          </p>
          <p className="m-0 mt-1 text-md text-ink-2" data-testid="tip-body">
            {t(keys.bodyKey, keys.params)}
          </p>
        </div>
        {/* Bottom row: Back far left (none on the first tip), the primary far right and never moving. DOM order is the
            keyboard order: primary, Back, then Skip (last in the DOM, drawn top right). Too narrow to share a row
            (200% zoom): stacked, primary on top at full width, Back below; Skip stays top right. */}
        <div
          ref={cardButtonsRef}
          className={`flex shrink-0 gap-4 px-4 pb-4 pt-3 ${
            cardButtonsStacked(cardWidth, last ? t('tips.done') : t('tips.next'), active.index > 0 ? t('tips.back') : null) ? 'flex-col items-stretch' : 'flex-row-reverse items-center justify-between'
          }`}
        >
          <Button size="sm" variant="primary" onClick={() => nextTip()} data-testid="tip-next" className="min-h-[44px]">
            {last ? t('tips.done') : t('tips.next')}
          </Button>
          {active.index > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              tone="neutral"
              onClick={() => prevTip()}
              data-testid="tip-back"
              className="min-h-[44px] text-ink-2"
            >
              {t('tips.back')}
            </Button>
          ) : null}
        </div>
        {last ? null : (
          <Button
            size="sm"
            variant="ghost"
            tone="neutral"
            onClick={() => finishGuide('skipped')}
            data-testid="tip-skip"
            className="absolute right-2 top-1 min-h-[44px] text-ink-2"
          >
            {t('tips.skip')}
          </Button>
        )}
      </div>
    </div>,
    document.body
  );
}
