import type { Rect } from './targets';

/**
 * 1.4.4 round 4: the plate has NO fill and no backing. It is a CLEAR ROUNDED WINDOW onto the real page (the veil is cut
 * out along it), so nothing inside the window can mismatch the page. Notes below describe the geometry only.
 *
 * THE PLATE (owner review of the first build: a square hole showed as a lighter rectangle behind a pill button, and
 * the outline was not concentric with the control). The lifted region is ONE rounded shape:
 *
 *   plate   = the control's box inflated by an even margin (6px), clamped to the viewport;
 *   radius  = the control's own computed border radius + the margin (so the plate is concentric with the control:
 *             a pill gets a pill plate), never more than half the plate's shorter side;
 *   ring    = (unused now: kept for tests) plate minus control;
 *   outline = the ink stroke along the plate's edge, exactly;
 *   veil    = the whole viewport minus the plate (a true rounded cut-out, even-odd), so nothing square shows.
 * PURE, so the maths is unit-tested; how it looks is only provable in a browser.
 */
export const PLATE_MARGIN = 6;
/** A multi-row group (the Care group in the sidebar) never gets an oval: its window uses at most the card radius. */
export const GROUP_MAX_RADIUS = 16;
/** The radius for a target that has none of its own and holds no control (a wrapper around plain text). */
export const FIELD_RADIUS = 12;

export interface Plate {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  /** Sides that sit on the viewport edge (the window was clamped there): their corners are square, so the shape reads
   *  as deliberately flush with the screen edge instead of a curve cut in half. */
  flush?: { left: boolean; right: boolean; top: boolean; bottom: boolean };
}

/** First px value of a computed `border-radius` shorthand/longhand ("9999px", "12px 8px"); anything else is 0. */
export function parseRadiusPx(css: string | null | undefined): number {
  const m = /^\s*(-?\d*\.?\d+)px/.exec(css ?? '');
  const n = m ? Number.parseFloat(m[1]) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** A control's radius can never exceed half its shorter side (a pill reports 9999px). */
export function clampRadius(radius: number, width: number, height: number): number {
  return Math.max(0, Math.min(radius, Math.min(width, height) / 2));
}

export function computePlate(p: {
  rect: Rect;
  /** The control's computed border radius in px (0 when square or unknown). */
  radius: number;
  viewport: { width: number; height: number };
  margin?: number;
  /** Extra clear space below the control (it draws an underline or divider on its bottom edge). */
  extraBottom?: number;
}): { plate: Plate; control: Plate } {
  const margin = p.margin ?? PLATE_MARGIN;
  const control: Plate = {
    x: p.rect.x,
    y: p.rect.y,
    width: p.rect.width,
    height: p.rect.height,
    radius: clampRadius(p.radius, p.rect.width, p.rect.height),
  };
  // Inflate evenly, then clamp inside the viewport (a control at the very edge keeps the plate on screen).
  const left = Math.max(0, p.rect.x - margin);
  const top = Math.max(0, p.rect.y - margin);
  const right = Math.min(p.viewport.width, p.rect.x + p.rect.width + margin);
  const bottom = Math.min(p.viewport.height, p.rect.y + p.rect.height + margin + (p.extraBottom ?? 0));
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  const flush = {
    left: p.rect.x - margin < 0,
    right: p.rect.x + p.rect.width + margin > p.viewport.width,
    top: p.rect.y - margin < 0,
    bottom: p.rect.y + p.rect.height + margin + (p.extraBottom ?? 0) > p.viewport.height,
  };
  return {
    control,
    plate: {
      x: left,
      y: top,
      width,
      height,
      radius: clampRadius(control.radius + margin, width, height),
      ...(flush.left || flush.right || flush.top || flush.bottom ? { flush } : {}),
    },
  };
}

/** SVG path of a rounded rectangle (clockwise); a corner on a flush side is square. */
export function roundedRectPath(r: Plate): string {
  const { x, y, width: w, height: h } = r;
  const k = clampRadius(r.radius, w, h);
  const f = r.flush;
  const tl = f && (f.left || f.top) ? 0 : k;
  const tr = f && (f.right || f.top) ? 0 : k;
  const br = f && (f.right || f.bottom) ? 0 : k;
  const bl = f && (f.left || f.bottom) ? 0 : k;
  if (tl + tr + br + bl <= 0) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
  return (
    `M${x + tl} ${y}H${x + w - tr}` +
    (tr ? `A${tr} ${tr} 0 0 1 ${x + w} ${y + tr}` : '') +
    `V${y + h - br}` +
    (br ? `A${br} ${br} 0 0 1 ${x + w - br} ${y + h}` : '') +
    `H${x + bl}` +
    (bl ? `A${bl} ${bl} 0 0 1 ${x} ${y + h - bl}` : '') +
    `V${y + tl}` +
    (tl ? `A${tl} ${tl} 0 0 1 ${x + tl} ${y}` : '') +
    'Z'
  );
}

/** CSS border-radius for the plate (a corner on a flush side is square), for the outline element. */
export function cornerRadii(p: Plate): string {
  const k = clampRadius(p.radius, p.width, p.height);
  const f = p.flush;
  const c = (a: boolean, b: boolean): number => (f && (a || b) ? 0 : k);
  return `${c(f?.left ?? false, f?.top ?? false)}px ${c(f?.right ?? false, f?.top ?? false)}px ${c(f?.right ?? false, f?.bottom ?? false)}px ${c(f?.left ?? false, f?.bottom ?? false)}px`;
}

/** The plate pulled inward by `d` on every side (the outline's stroke is centred on this, so it is never cut by the screen edge). */
export function insetPlate(p: Plate, d: number): Plate {
  return { ...p, x: p.x + d, y: p.y + d, width: Math.max(0, p.width - 2 * d), height: Math.max(0, p.height - 2 * d), radius: Math.max(0, p.radius - d) };
}

/** The veil: the whole viewport with the plate cut out (use with `evenodd`). */
export function veilPath(viewport: { width: number; height: number }, plate: Plate): string {
  return `M0 0H${viewport.width}V${viewport.height}H0Z${roundedRectPath(plate)}`;
}

/** The plate ring: the plate minus the control (use with `evenodd`). */
export function ringPath(plate: Plate, control: Plate): string {
  return `${roundedRectPath(plate)}${roundedRectPath(control)}`;
}

/** The hairline's x: centred on the CONTROL, kept on the flat part of the plate's edge (never on a corner curve). */
export function hairlineX(plate: Plate, controlCenterX: number): number {
  const lo = plate.x + plate.radius;
  const hi = plate.x + plate.width - plate.radius;
  if (lo >= hi) return Math.round(plate.x + plate.width / 2);
  return Math.round(Math.min(Math.max(controlCenterX, lo), hi));
}
