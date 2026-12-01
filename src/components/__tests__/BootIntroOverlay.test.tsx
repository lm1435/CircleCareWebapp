/**
 * BootIntroOverlay: the cold-start intro ("D2 then fade out", 1.4.4), parity with mobile's
 * utils/bootIntro.ts + App.tsx ready gate.
 *
 * Positive: renders ring + wordmark + tagline with the intro classes; lifts at 1233 ms when
 * nothing is booting, fades for 400 ms, then is gone; waits for a BootScreen to unmount,
 * then lifts; the 10 s cap lifts it regardless.
 * Negative: never lifts before the intro has shown; never while a BootScreen is up (until
 * the cap); never replays on the same page load; Reduce Motion has no draw or rise (CSS);
 * hidden from assistive tech and click-through.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import '@/i18n';
import {
  BootIntroOverlay,
  BootScreen,
  BOOT_INTRO_FADE_MS,
  BOOT_INTRO_MAX_MS,
  BOOT_INTRO_SETTLE_MS,
  BOOT_INTRO_SHOWN_MS,
  __resetBootSessionForTests,
} from '@/components/BootScreen';

const ROOT = path.join(__dirname, '../../..');
const css = () => fs.readFileSync(path.join(ROOT, 'src/styles/globals.css'), 'utf8');

const phase = () => screen.queryByTestId('boot-intro')?.getAttribute('data-phase') ?? 'gone';
const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
  __resetBootSessionForTests();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('BootIntroOverlay renders the D2 intro', () => {
  it('ring, wordmark and tagline, with the intro motion classes', () => {
    render(<BootIntroOverlay />);
    const overlay = screen.getByTestId('boot-intro');
    expect(overlay).toHaveClass('fixed', 'inset-0', 'bg-bg', 'cc-boot-overlay');
    expect(screen.getByTestId('boot-ring')).toHaveClass('cc-intro-ring');
    expect(screen.getByTestId('boot-wordmark')).toHaveTextContent('CircleCare');
    expect(screen.getByTestId('boot-wordmark')).toHaveClass('cc-intro-rise');
    expect(screen.getByTestId('boot-tagline')).toHaveTextContent('Caring together');
    expect(screen.getByTestId('boot-tagline')).toHaveClass('cc-intro-rise', 'cc-intro-rise-late');
    // The mark does not breathe or move during the intro.
    expect(screen.getByTestId('boot-mark-wrap')).not.toHaveClass('cc-boot-breath');
  });

  it('frame 0 is the BootScreen mark position: same pinned box, same 120px mark', () => {
    render(<BootIntroOverlay />);
    const box = screen.getByTestId('boot-mark-wrap').parentElement!;
    expect(box).toHaveClass('absolute', 'top-1/2', '-mt-[88px]');
    expect(screen.getByTestId('boot-mark-light')).toHaveAttribute('width', '120');
  });

  it('is hidden from assistive tech and click-through (never traps focus or clicks)', () => {
    render(<BootIntroOverlay />);
    const overlay = screen.getByTestId('boot-intro');
    expect(overlay).toHaveAttribute('aria-hidden', 'true');
    expect(overlay).toHaveClass('pointer-events-none');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('CSS: ConceptD timings (ring 133 / 500, name 333 / 400, tagline 466), 400 ms fade out', () => {
    const c = css();
    expect(c).toMatch(/\.cc-intro-ring circle \{\s*animation: cc-intro-draw 500ms cubic-bezier\(0\.42, 0, 0\.58, 1\) 133ms both;/);
    expect(c).toMatch(/\.cc-intro-ring \{\s*animation: cc-boot-fade 500ms cubic-bezier\(0\.33, 1, 0\.68, 1\) 133ms both;/);
    expect(c).toMatch(/\.cc-intro-rise \{\s*animation: cc-intro-rise 400ms cubic-bezier\(0\.33, 1, 0\.68, 1\) 333ms both;/);
    expect(c).toMatch(/\.cc-intro-rise-late \{\s*animation-delay: 466ms;/);
    expect(c).toMatch(/transform: translateY\(8px\) scale\(0\.98\);/);
    expect(c).toMatch(/\.cc-boot-overlay \{\s*transition: opacity 400ms/);
  });

  it('CSS, Reduce Motion: no draw and no rise, a 250 ms cross-fade in, the 400 ms fade out kept', () => {
    const c = css();
    const rm = c.slice(c.indexOf('Beats the global 0.01ms rule'));
    const block = rm.slice(0, rm.indexOf('\n  }\n'));
    expect(block).toMatch(/\.cc-intro-rise-late \{\s*animation: cc-boot-fade 250ms [^;]* 133ms both !important;/);
    expect(block).toMatch(/\.cc-intro-ring circle \{\s*animation: none !important;\s*stroke-dashoffset: 0;/);
    expect(block).toMatch(/\.cc-boot-overlay \{\s*transition: opacity 400ms [^;]*!important;/);
    expect(block).not.toMatch(/cc-intro-draw|cc-intro-rise \d/);
  });
});

describe('BootIntroOverlay timing', () => {
  it('nothing booting: holds until the intro has shown (1233 ms), fades 400 ms, then is gone', () => {
    render(<BootIntroOverlay />);
    advance(BOOT_INTRO_SHOWN_MS - 1);
    expect(phase()).toBe('intro');
    advance(1);
    expect(phase()).toBe('out');
    expect(screen.getByTestId('boot-intro')).toHaveClass('cc-boot-overlay-out');
    advance(BOOT_INTRO_FADE_MS - 1);
    expect(phase()).toBe('out');
    advance(1);
    expect(phase()).toBe('gone');
    // Gone by ~1.6 s after it appeared.
    expect(BOOT_INTRO_SHOWN_MS + BOOT_INTRO_FADE_MS).toBeLessThanOrEqual(1650);
  });

  it('app still booting: stays on the finished lockup past the intro, lifts once the BootScreen goes', () => {
    const app = render(<BootScreen />);
    render(<BootIntroOverlay />);
    advance(3000);
    expect(phase()).toBe('intro');
    app.unmount();
    // A BootScreen may hand over to another (AuthGuard -> Suspense fallback): settle first.
    advance(BOOT_INTRO_SETTLE_MS - 1);
    expect(phase()).toBe('intro');
    advance(1);
    expect(phase()).toBe('out');
  });

  it('a hand-over between two BootScreens does not lift it', () => {
    const first = render(<BootScreen />);
    render(<BootIntroOverlay />);
    advance(BOOT_INTRO_SHOWN_MS + 200);
    first.unmount();
    advance(BOOT_INTRO_SETTLE_MS / 2);
    render(<BootScreen />);
    advance(BOOT_INTRO_SETTLE_MS * 3);
    expect(phase()).toBe('intro');
  });

  it('never ready: lifts after the 10 s cap regardless', () => {
    render(<BootScreen />);
    render(<BootIntroOverlay />);
    advance(BOOT_INTRO_MAX_MS - 1);
    expect(phase()).toBe('intro');
    advance(1);
    expect(phase()).toBe('out');
  });

  it('cold start only: a second overlay on the same page load renders nothing', () => {
    const first = render(<BootIntroOverlay />);
    advance(BOOT_INTRO_SHOWN_MS + BOOT_INTRO_FADE_MS);
    first.unmount();
    render(<BootIntroOverlay />);
    expect(screen.queryByTestId('boot-intro')).toBeNull();
  });
});

describe('wiring', () => {
  it('App.tsx renders it once, outside (after) the Suspense boundary', () => {
    const app = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
    expect(app.match(/<BootIntroOverlay \/>/g)).toHaveLength(1);
    expect(app.indexOf('<BootIntroOverlay />')).toBeGreaterThan(app.indexOf('</Suspense>'));
  });
});
