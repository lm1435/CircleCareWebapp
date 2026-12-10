import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui';
import { cardButtonsStacked, tipCopyKeys } from './guides';
import { prefersReducedMotion } from '@/components/ui/motion';
import { TIP_MOVE_MS, cardMoveFrom, computeCardLeft, computeTipPlacement, type HBounds } from './placement';
import { computePlate, cornerRadii, hairlineX, roundedRectPath, veilPath, type Plate } from './plate';
import { useTipsStore, announceTip, dropCurrentTip, dropUnfindableFrom, finishGuide, nextTip, prevTip } from './tipsStore';
import { TIP_CHROME_TEXT, rootFontScale, useLargeText } from './textScale';
import { getActiveCtx } from './tipsRuntime';
import { useTipTarget } from './useTipTarget';

/**
 * LOOK B, "paper card" (docs/mocks-144/first-item-required/06-tips-paper-card.png), drawn in a portal.
 *
 * HOW THE LIFT WORKS: the page is faded (no blur) by ONE tint layer with a rounded cut-out (the plate: the control's box
 * plus an even 6px margin, radius = the control's own radius + margin). The control itself is never moved, re-parented or
 * re-styled. It is only SHOWN: a guide is not interactive (owner 2026-11-29), so a full-viewport blocker covers the hole too
 * and the capture-phase guard below swallows pointer, key and input events that do not belong to the card.
 * Around the hole: a 1.5px ink outline, a 1.5px ink hairline down to the card, and the card with the same 1.5px ink border.
 *
 * THEMING: tint = the page colour at 90%, outline, hairline AND card border = the one ink colour at 1.5px, card =
 * the `tip-card` token (white in light; in dark one step lighter than the card surface). Forced colours: the veil goes opaque Canvas, the outline and
 * card use system colours, so the card and the target outline still show.
 *
 * KEYBOARD: while a tip is up the page (#root) is `aria-hidden` and the card is a modal dialog (`inert` was tried and refused: it
 * breaks the hit test that proves a control is drawn); Tab cycles the card's buttons (Back, Next/Done, Skip) only. The guard
 * keeps the page out of reach: focus that lands outside goes to the card (to the
 * focus holder while no card is drawn; never `blur()`, which sent it to <body> and made a Modal under the veil fight back),
 * and keys and input aimed outside the card are swallowed, except Cmd/Ctrl/Alt combinations and F-keys (browser and
 * assistive shortcuts). Escape is the PREVIOUS tip, or Skip on the first tip (unchanged from before).
 * Focus lands on the card (announced "Tip, 1 of 3") and returns afterwards. Outcomes: done, skipped, or interrupted (unmarked).
 */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// FADE ONLY (owner 2026-11-28, "fade it"): ONE tint in the theme's page colour, no blur anywhere, so Chromium and WebKit
// look the same. Strong enough that the page clearly recedes, light enough that it stays faintly visible.
const TINT = 'fixed bg-bg/90 motion-safe:animate-fade-in forced-colors:bg-[Canvas]';

/** How long a tip's control may take to be found, scrolled into view and settled before it is skipped. */
const TARGET_WAIT_MS = 2500;
/** The counter / Skip tips row above the text (one 44px touch target tall). */
const TOP_ROW_PX = 44;
/** Hole radius for a control that reports none (never a sharp corner that lets the page peek through the band). */
const FRAME_FALLBACK_RADIUS = 4;
/** The content region a control lives in (a dialog's panel, the page's main column): the card stays inside it. */
const REGION_SELECTOR = '[role="dialog"]:not([data-tip-card]), main';

function regionBounds(el: HTMLElement | null): HBounds | null {
  const region = el?.closest<HTMLElement>(REGION_SELECTOR);
  if (!region) return null;
  const r = region.getBoundingClientRect();
  return r.width > 0 ? { left: r.left, right: r.right } : null;
}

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
  const largeText = useLargeText();
  // Measured fallback: the estimate said the buttons share a row, but they do not fit (long label, odd font). Per tip.
  const [forceStack, setForceStack] = useState('');
  const returnFocusRef = useRef<HTMLElement | null>(null);
  // The one always-mounted focus holder inside the overlay: focus rests here while no card is drawn (between tips, while a
  // target is being scrolled to), so it never falls to <body> where the dialog under the veil would pull it back.
  const holderRef = useRef<HTMLDivElement>(null);
  const drawnRef = useRef(false);
  // The guide the person replayed (a ref: it must survive the render in which `active` becomes null).
  const replayOfRef = useRef<string | null>(null);
  replayOfRef.current = active?.replay ? active.guide : (active ? null : replayOfRef.current);

  // Remember where focus was when the guide opened; give it back when it ends.
  useEffect(() => {
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null;
    return () => {
      const back = returnFocusRef.current;
      if (back && back.isConnected) {
        back.focus({ preventScroll: true });
        return;
      }
      // A guide started by "Replay page tips": that button was removed while the guide ran and is rendered anew once it ends.
      const replayed = replayOfRef.current;
      if (replayed) {
        window.setTimeout(() => {
          const ae = document.activeElement;
          if (ae && ae !== document.body) return;
          document.querySelector<HTMLElement>(`[data-replay-guide="${replayed}"]`)?.focus({ preventScroll: true });
        }, 0);
      }
    };
  }, []);

  // While a tip shows the page is hidden from assistive technology (`aria-hidden` on #root) and the card is `aria-modal`: the
  // card is the only thing a screen reader reaches. NOT `inert`: it makes `elementFromPoint` skip the page, so the reachability
  // check that decides whether a control is drawn over would fail for every tip. Pointer and keyboard stay with the guard below.
  useEffect(() => {
    const page = document.getElementById('root');
    if (!page) return undefined;
    const had = page.getAttribute('aria-hidden');
    page.setAttribute('aria-hidden', 'true');
    return () => {
      if (had === null) page.removeAttribute('aria-hidden');
      else page.setAttribute('aria-hidden', had);
    };
  }, []);

  // No card drawn (between tips): focus waits on the holder, never on <body>.
  useEffect(() => {
    if (drawnRef.current) return;
    if (!document.activeElement?.closest?.('[data-tip-overlay]')) holderRef.current?.focus({ preventScroll: true });
  });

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
  drawnRef.current = drawn;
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
    const h = body && buttons ? TOP_ROW_PX + body.scrollHeight + buttons.offsetHeight + 2 : cardRef.current?.offsetHeight;
    if (h && Math.abs(h - cardHeight) > 1) setCardHeight(h);
    // Side by side but wider than the card: stack them for this tip (full width, primary on top).
    if (buttons && !buttons.className.includes('flex-col') && buttons.scrollWidth > buttons.clientWidth + 1 && forceStack !== stepKey) {
      setForceStack(stepKey);
    }
  });

  // The guard. Escape = previous tip (Skip on the first); Tab cycles the card only; anything aimed outside the card
  // (the highlighted control and the page behind) is swallowed, so a click or key on it does nothing: no action, no advance,
  // no end. The listeners are in the capture phase on `document`, so they run before the app's own handlers.
  useEffect(() => {
    if (!active) return;
    const inOverlay = (target: EventTarget | null): boolean => {
      const node = target instanceof Node ? (target instanceof Element ? target : target.parentElement) : null;
      return !!node?.closest('[data-tip-overlay]');
    };
    // Browser and assistive shortcuts are never ours to swallow: Cmd/Ctrl/Alt combinations (reload, zoom, find, screen
    // reader commands) and the function keys go through untouched.
    const isShortcut = (e: Event): boolean =>
      e instanceof KeyboardEvent && (e.metaKey || e.ctrlKey || e.altKey || /^F\d{1,2}$/.test(e.key));
    const swallow = (e: Event): void => {
      if (inOverlay(e.target) || isShortcut(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (isShortcut(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        // Back to the previous tip when there is one; Skip on the first.
        if ((useTipsStore.getState().active?.index ?? 0) > 0) prevTip();
        else finishGuide('skipped');
        return;
      }
      if (e.key !== 'Tab') {
        swallow(e);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const card = cardRef.current;
      if (!card) return; // between tips: nothing to focus, and nothing behind the veil may take focus
      const order = Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (order.length === 0) return;
      const idx = order.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey
        ? order[idx <= 0 ? order.length - 1 : idx - 1]
        : order[idx < 0 || idx >= order.length - 1 ? 0 : idx + 1];
      next.focus();
    };
    // Focus that lands outside the overlay (a script, the app) is pulled back to the card, or to the holder while no card is
    // drawn. Never `blur()`: that sends focus to <body>, where a dialog under the veil pulls it back, and the two would loop.
    const onFocusIn = (e: FocusEvent): void => {
      if (inOverlay(e.target)) return;
      (cardRef.current ?? holderRef.current)?.focus({ preventScroll: true });
    };
    const blocked = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'touchstart', 'touchend', 'keyup', 'keypress', 'beforeinput', 'input'];
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    blocked.forEach((type) => document.addEventListener(type, swallow, true));
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
      blocked.forEach((type) => document.removeEventListener(type, swallow, true));
    };
  }, [active !== null]);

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
  const cardWidth = Math.min(360, viewport.width - 32);
  const cardLeft = rect
    ? computeCardLeft({ rect, cardWidth, viewportWidth: viewport.width, bounds: regionBounds(el) })
    : 0;

  // THE MOVE between tips (owner 1.4.4: "on web the tips jump around everywhere cause the page is wider"): when the card
  // is drawn for a NEW tip, it glides from where the previous tip's card was (a short transform animation) instead of
  // jumping. Re-measures of the same tip (scroll, resize) follow at once. Reduced motion: no animation, it just appears.
  // The first render of a new tip still carries the previous control's box (the target hook re-measures in its layout
  // effect), so a position only counts once the measured element IS this tip's control.
  const lastCardRef = useRef<{ key: string; left: number; top: number } | null>(null);
  const forThisStep = !!(el && step && el.closest(`[data-tip-target="${step.target}"]`));
  useLayoutEffect(() => {
    if (!drawn || !placement || !forThisStep) return;
    const next = { left: cardLeft, top: placement.top };
    const prev = lastCardRef.current;
    lastCardRef.current = { key: stepKey, ...next };
    if (!prev || prev.key === stepKey) return;
    const from = cardMoveFrom(prev, next, prefersReducedMotion());
    const card = cardRef.current;
    if (!from || !card || typeof card.animate !== 'function') return;
    card.animate([{ transform: `translate(${from.dx}px, ${from.dy}px)` }, { transform: 'translate(0px, 0px)' }], {
      duration: TIP_MOVE_MS,
      easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)',
    });
  });

  if (!active || !step) return null;
  // Between tips (the next control is being scrolled into view, measured or checked) the overlay NEVER drops: the same
  // tint and a full-screen click blocker stay, so the page never looks idle or clickable. Only the card waits.
  if (!rect || !geo || !placement || !settled || !reachable) {
    return createPortal(
      <div className="pointer-events-none fixed inset-0 z-[60]" data-tip-overlay data-tip-guide={active.guide} data-tip-waiting="">
        <div ref={holderRef} tabIndex={-1} data-tip-focus-holder="" className="outline-none" />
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
  const tipState = el?.getAttribute('data-tip-state');
  const keys = tipCopyKeys(step, ctx, tipState === 'no_time' || tipState === 'shifts' ? tipState : null);
  const total = active.steps.length;
  const index = active.index + 1;
  const last = active.index >= total - 1;

  const { plate, control } = geo;
  // MATCHES MOBILE ("A, solid plate"): the veil's hole is exactly the control (its own radius; a small one when it has none, so
  // no page corner peeks through). The band between the control and the outline is drawn as a card-coloured frame.
  const hole: Plate = { ...control, radius: control.radius > 0 ? control.radius : FRAME_FALLBACK_RADIUS };
  const bandPath = `path(evenodd, '${roundedRectPath({ ...plate, x: 0, y: 0 })}${roundedRectPath({ ...hole, x: hole.x - plate.x, y: hole.y - plate.y })}')`;
  const stacked =
    forceStack === stepKey ||
    largeText ||
    cardButtonsStacked(cardWidth, last ? t('tips.done') : t('tips.next'), active.index > 0 ? t('tips.back') : null, rootFontScale());
  const center = rect.x + rect.width / 2;
  // The hairline starts at the plate's edge, centred on the control (never on a corner curve).
  const hairX = hairlineX(plate, center);
  // The veil keeps its rounded window, but the click blocker is the WHOLE viewport: the highlighted control is inert too.
  const blockerClip = `path(evenodd, '${veilPath(viewport, hole)}')`;

  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[60]" data-tip-overlay data-tip-guide={active.guide} data-tip-target-id={step.target}>
      <div ref={holderRef} tabIndex={-1} data-tip-focus-holder="" className="outline-none" />
      <div
        className={TINT}
        data-testid="tip-veil"
        data-veil-path={veilPath(viewport, hole)}
        data-hole={`${hole.x},${hole.y},${hole.width},${hole.height},r${hole.radius}`}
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
        style={{ width: viewport.width, height: viewport.height }}
      />
      {/* The solid band: card colour from the outline in to the control's own edge; the control area stays open (clip-path). */}
      <div
        aria-hidden="true"
        data-testid="tip-frame"
        className="pointer-events-none fixed bg-tip-card forced-colors:bg-[Canvas]"
        style={{ left: plate.x, top: plate.y, width: plate.width, height: plate.height, clipPath: bandPath, WebkitClipPath: bandPath }}
      />
      {/* The window's ink outline, exactly on the rounded rectangle. No fill of its own: the band behind it is the frame. */}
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
          // Keyed per tip: it fades in at the new control while the card glides over, never trailing across the page.
          key={stepKey}
          className="pointer-events-none fixed w-[1.5px] bg-ink forced-colors:bg-[CanvasText] motion-safe:animate-fade-in"
          style={{ left: hairX - 0.75, top: placement.hairline.top, height: placement.hairline.height }}
        />
      )}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        data-tip-card
        data-testid="tip-card"
        aria-label={t('tips.a11y.card', { index, total })}
        className="pointer-events-auto fixed grid grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden rounded-2xl border-[1.5px] border-ink bg-tip-card shadow-md outline-none! focus-visible:outline-none! forced-colors:border-[CanvasText] forced-colors:bg-[Canvas] motion-safe:animate-fade-in"
        style={{ left: cardLeft, top: placement.top, width: cardWidth, maxHeight: placement.maxHeight }}
      >
        {/* Counter top-left, Skip tips top-right: ONE row (a grid, so a long "Skip tips" never lands on the counter or the
            title), the same size class as Back and the primary button; Skip is the quieter colour. DOM order stays
            counter, text, primary, Back, Skip (keyboard order). */}
        <p
          className={`col-start-1 row-start-1 m-0 flex min-h-[44px] items-center pl-4 pr-2 pt-1 text-ink-3 ${TIP_CHROME_TEXT}`}
          data-testid="tip-progress"
        >
          {t('tips.progress', { index, total })}
        </p>
        {/* The text scrolls inside the card when the screen is too short (200% zoom, large text); the buttons below it
            never scroll away. */}
        <div ref={cardBodyRef} className="col-span-2 row-start-2 min-h-0 overflow-y-auto px-4 pb-1" data-testid="tip-card-body">
          <p className="m-0 text-lg font-semibold text-ink" data-testid="tip-title">
            {t(keys.titleKey)}
          </p>
          <p className="m-0 mt-1 text-md text-ink-2" data-testid="tip-body">
            {t(keys.bodyKey, keys.params)}
          </p>
        </div>
        {/* Bottom row: Back far left (none on the first tip), the primary far right and never moving. DOM order is the
            keyboard order: primary, Back, then Skip (last in the DOM, drawn top right). Too narrow to share a row
            (200% zoom, large text): stacked full width, primary on top, Back below; Skip stays top right. */}
        <div
          ref={cardButtonsRef}
          className={`col-span-2 row-start-3 flex shrink-0 gap-4 px-4 pb-4 pt-3 ${
            stacked ? 'flex-col items-stretch' : 'flex-row-reverse items-center justify-between'
          }`}
        >
          <Button size="sm" variant="primary" onClick={() => nextTip()} data-testid="tip-next" className={`min-h-[44px] ${TIP_CHROME_TEXT} ${stacked ? 'w-full' : ''}`}>
            {last ? t('tips.done') : t('tips.next')}
          </Button>
          {active.index > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              tone="neutral"
              onClick={() => prevTip()}
              data-testid="tip-back"
              className={`min-h-[44px] text-ink-2 ${TIP_CHROME_TEXT} ${stacked ? 'w-full' : ''}`}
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
            className={`col-start-2 row-start-1 min-h-[44px] self-center font-normal text-ink-3 ${TIP_CHROME_TEXT}`}
          >
            {t('tips.skip')}
          </Button>
        )}
      </div>
    </div>,
    document.body
  );
}
