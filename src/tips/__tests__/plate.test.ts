import { describe, expect, it } from 'vitest';
import { computeTipPlacement } from '../placement';
import { clampRadius, computePlate, hairlineX, parseRadiusPx, PLATE_MARGIN, ringPath, roundedRectPath, veilPath } from '../plate';

const VP = { width: 390, height: 800 };

describe('the plate geometry', () => {
  it('POSITIVE: the plate is the control inflated by an even margin (6px)', () => {
    const { plate, control } = computePlate({ rect: { x: 100, y: 200, width: 80, height: 40 }, radius: 8, viewport: VP });
    expect(PLATE_MARGIN).toBe(6);
    expect(plate).toMatchObject({ x: 94, y: 194, width: 92, height: 52 });
    expect(control).toMatchObject({ x: 100, y: 200, width: 80, height: 40, radius: 8 });
  });

  it('POSITIVE: plate radius = the control radius + the margin (concentric with the control)', () => {
    const { plate } = computePlate({ rect: { x: 100, y: 200, width: 80, height: 40 }, radius: 8, viewport: VP });
    expect(plate.radius).toBe(14);
  });

  it('POSITIVE: a pill button (computed 9999px) gives a pill plate: control radius = half its height, plate = that + margin', () => {
    const radius = parseRadiusPx('9999px');
    const { plate, control } = computePlate({ rect: { x: 250, y: 300, width: 100, height: 44 }, radius, viewport: VP });
    expect(control.radius).toBe(22);
    expect(plate.radius).toBe(28); // half of the plate's 56px height
    expect(plate.height).toBe(56);
  });

  it('radius parsing: px only; shorthand takes the first value; percentages, auto and junk are 0', () => {
    expect(parseRadiusPx('12px')).toBe(12);
    expect(parseRadiusPx('12px 4px')).toBe(12);
    expect(parseRadiusPx('50%')).toBe(0);
    expect(parseRadiusPx('')).toBe(0);
    expect(parseRadiusPx(null)).toBe(0);
    expect(clampRadius(9999, 100, 44)).toBe(22);
    expect(clampRadius(-3, 100, 44)).toBe(0);
  });

  it('NEGATIVE: a square control still gets a rounded plate edge only by the margin (never a larger radius)', () => {
    const { plate } = computePlate({ rect: { x: 100, y: 200, width: 200, height: 40 }, radius: 0, viewport: VP });
    expect(plate.radius).toBe(6);
  });

  it('NEGATIVE: the plate is clamped inside the viewport (a control at the edge keeps the plate on screen)', () => {
    const { plate } = computePlate({ rect: { x: 2, y: 3, width: 386, height: 44 }, radius: 10, viewport: VP });
    expect(plate.x).toBe(0);
    expect(plate.y).toBe(0);
    expect(plate.x + plate.width).toBeLessThanOrEqual(VP.width);
    const bottom = computePlate({ rect: { x: 10, y: 770, width: 60, height: 30 }, radius: 10, viewport: VP });
    expect(bottom.plate.y + bottom.plate.height).toBeLessThanOrEqual(VP.height);
  });

  it('hairline: starts at the plate edge, centred on the control, and stays off the corner curves', () => {
    const { plate } = computePlate({ rect: { x: 250, y: 300, width: 100, height: 44 }, radius: 22, viewport: VP });
    expect(hairlineX(plate, 300)).toBe(300);
    expect(hairlineX(plate, 5)).toBe(plate.x + plate.radius);
    expect(hairlineX(plate, 999)).toBe(plate.x + plate.width - plate.radius);
    // The placement is computed against the plate, so the hairline's top is the plate's bottom edge (card below).
    const p = computeTipPlacement({ rect: plate, window: VP, insets: { top: 0, bottom: 0 }, cardHeight: 150 });
    expect(p.mode).toBe('below');
    expect(p.hairline?.top).toBe(plate.y + plate.height);
  });

  it('hairline above: ends at the plate top edge', () => {
    const { plate } = computePlate({ rect: { x: 20, y: 700, width: 100, height: 44 }, radius: 10, viewport: VP });
    const p = computeTipPlacement({ rect: plate, window: VP, insets: { top: 0, bottom: 0 }, cardHeight: 150 });
    expect(p.mode).toBe('above');
    expect((p.hairline?.top ?? 0) + (p.hairline?.height ?? 0)).toBe(plate.y);
  });

  it('paths: one rounded cut-out in the veil, the ring is plate minus control, a square plate degrades to a rectangle', () => {
    const { plate, control } = computePlate({ rect: { x: 100, y: 200, width: 80, height: 40 }, radius: 8, viewport: VP });
    const veil = veilPath(VP, plate);
    expect(veil.startsWith('M0 0H390V800H0Z')).toBe(true);
    expect(veil).toContain('A14 14 0 0 1'); // the rounded corners of the cut-out
    expect(ringPath(plate, control)).toBe(roundedRectPath(plate) + roundedRectPath(control));
    expect(roundedRectPath({ x: 0, y: 0, width: 10, height: 10, radius: 0 })).toBe('M0 0H10V10H0Z');
  });

  it('target types: input / full-width row / sidebar row / bottom-bar cell / Care strip / circle switcher all give an even, on-screen plate', () => {
    const cases = [
      { name: 'input', rect: { x: 20, y: 120, width: 350, height: 48 }, radius: 8 },
      { name: 'full-width row', rect: { x: 0, y: 400, width: 390, height: 56 }, radius: 0 },
      { name: 'sidebar row', rect: { x: 16, y: 300, width: 240, height: 44 }, radius: 9999 },
      { name: 'bottom-bar cell', rect: { x: 150, y: 736, width: 60, height: 52 }, radius: 12 },
      { name: 'care strip', rect: { x: 20, y: 90, width: 350, height: 44 }, radius: 9999 },
      { name: 'circle switcher', rect: { x: 100, y: 8, width: 160, height: 44 }, radius: 9999 },
    ];
    for (const c of cases) {
      const { plate, control } = computePlate({ rect: c.rect, radius: c.radius, viewport: VP });
      expect(plate.x, c.name).toBeGreaterThanOrEqual(0);
      expect(plate.y, c.name).toBeGreaterThanOrEqual(0);
      expect(plate.x + plate.width, c.name).toBeLessThanOrEqual(VP.width);
      expect(plate.y + plate.height, c.name).toBeLessThanOrEqual(VP.height);
      expect(plate.radius, c.name).toBeLessThanOrEqual(Math.min(plate.width, plate.height) / 2);
      expect(plate.radius, c.name).toBeGreaterThanOrEqual(control.radius);
    }
  });
});
