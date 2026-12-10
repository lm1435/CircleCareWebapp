import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/i18n';
import { Analytics } from '@/lib/analytics';
import { clearFirstRun } from '@/lib/firstRunDraft';
import { resetFirstRunFunnelForTests } from '@/lib/firstRunFunnel';
import { FirstRunWhoStep } from '../FirstRunWhoStep';
import { FirstRunNeedStep } from '../FirstRunNeedStep';

// 1.4.6 motion polish (web twin of the mobile glide): titles stay static, rows rise 12px staggered 50ms apart
// on a damped spring (damping 26, stiffness 200); opacity on its own 180ms ease-out.

const ROOT = join(__dirname, '..', '..', '..', '..');
const CSS = readFileSync(join(ROOT, 'styles', 'globals.css'), 'utf8');
const dir = join(ROOT, 'components', 'circles', 'firstRun');

const fri = (el: Element | null): string => (el as HTMLElement).style.getPropertyValue('--fr-i');

beforeEach(() => {
  clearFirstRun();
  sessionStorage.clear();
  resetFirstRunFunnelForTests();
  vi.spyOn(Analytics, 'firstRunRecipientSubmitted').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunRecipientViewed').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunNeedSelected').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunStepViewed').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunStepCompleted').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('first run glide: markup', () => {
  it('POSITIVE: the five Who rows are 1..5 in order and all carry the utility', () => {
    render(<FirstRunWhoStep onDone={vi.fn()} />);
    const ids = ['parent', 'partner', 'child', 'someone', 'self'];
    ids.forEach((id, i) => {
      const li = screen.getByTestId(`fr-who-${id}`).closest('li');
      expect(li?.className).toContain('animate-fr-glide-rise');
      expect(fri(li)).toBe(String(i + 1));
    });
  });

  it('NEGATIVE (owner 12-06): titles are static on Who and Need, like mobile (they ride the screen/modal arrival; only the rows rise)', () => {
    for (const ui of [<FirstRunWhoStep key="w" onDone={vi.fn()} />, <FirstRunNeedStep key="n" onDone={vi.fn()} />]) {
      const { unmount } = render(ui);
      const h = screen.getByRole('heading', { level: 1 });
      expect(h.className).not.toContain('animate-fr-glide-rise');
      expect(fri(h)).toBe('');
      expect((h as HTMLElement).style.getPropertyValue('--fr-rise')).toBe('');
      unmount();
    }
  });

  it('POSITIVE: Need rows stagger with increasing --fr-i', () => {
    render(<FirstRunNeedStep onDone={vi.fn()} />);
    const got = ['medication', 'appointment', 'task'].map((id) => fri(screen.getByTestId(`fr-need-${id}`).closest('li')));
    expect(got).toEqual(['1', '2', '3']);
  });

  it('POSITIVE: rows are clickable from frame 0 and still answer (onDone fires once per tap)', async () => {
    const onDone = vi.fn();
    render(<FirstRunNeedStep onDone={onDone} />);
    await userEvent.setup().click(screen.getByTestId('fr-need-task'));
    expect(onDone).toHaveBeenCalledWith('task');
  });

  it('NEGATIVE: the motion never blocks input: no inert, aria-hidden, disabled or pointer-events on rows; heading keeps focus', () => {
    render(<FirstRunWhoStep onDone={vi.fn()} />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    const btn = screen.getByTestId('fr-who-parent');
    expect(btn).toBeEnabled();
    for (const el of [btn, btn.closest('li'), btn.closest('ul')]) {
      expect(el).not.toHaveAttribute('inert');
      expect(el).not.toHaveAttribute('aria-hidden');
      expect((el as HTMLElement).className).not.toMatch(/pointer-events-none/);
    }
  });

  it('NEGATIVE: the selected/resting look is unchanged: the button keeps its classes and only gains a press scale', () => {
    render(<FirstRunWhoStep onDone={vi.fn()} />);
    const cls = screen.getByTestId('fr-who-parent').className;
    expect(cls).toContain('bg-cream');
    expect(cls).toContain('active:scale-[0.975]');
    expect(cls).toContain('motion-reduce:active:scale-100');
    expect(cls).not.toMatch(/(^|\s)scale-/);
  });
});

describe('first run glide: CSS', () => {
  it('POSITIVE: utility, keyframes, linear() spring and cubic-bezier fallback exist; opacity is a separate 180ms ease-out', () => {
    expect(CSS).toMatch(/@utility animate-fr-glide-rise \{/);
    expect(CSS).toMatch(/--ease-glide: cubic-bezier\(/);
    expect(CSS).toMatch(/@supports \(animation-timing-function: linear\(0, 1\)\)[\s\S]*--ease-glide: linear\(0,/);
    expect(CSS).toMatch(/--dur-glide-fade: 180ms/);
    expect(CSS).toContain('fr-glide-fade var(--dur-glide-fade) ease-out both');
    expect(CSS).toContain('calc(var(--fr-i, 0) * 50ms');
    const lin = CSS.match(/--ease-glide: (linear\([^)]*\))/)![1];
    const pts = lin.slice(7, -1).split(',').map(Number);
    expect(pts.length).toBeGreaterThanOrEqual(40);
    expect(pts[0]).toBe(0);
    expect(pts[pts.length - 1]).toBe(1);
    expect(Math.max(...pts)).toBeLessThanOrEqual(1.002); // near critically damped: no visible overshoot
  });

  it('POSITIVE: only transform and opacity are animated by the glide keyframes', () => {
    const kf = CSS.match(/@keyframes fr-glide-(move|fade) \{[\s\S]*?\n\}/g)!.join('\n');
    const props = [...kf.matchAll(/^\s+([a-z-]+):/gm)].map((m) => m[1]).filter((p) => p !== 'from' && p !== 'to');
    expect([...new Set(props)].sort()).toEqual(['opacity', 'transform']);
  });

  it('NEGATIVE (reduced motion): the utility drops the animation itself inside prefers-reduced-motion', () => {
    const u = CSS.match(/@utility animate-fr-glide-rise \{[\s\S]*?\n\}/)![0];
    expect(u).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*animation: none;/);
  });

  it('NEGATIVE: the markup uses the named utility, never an arbitrary animate-[ timing', () => {
    for (const f of ['FirstRunRows', 'FirstRunWhoStep', 'FirstRunNeedStep']) {
      expect(readFileSync(join(dir, `${f}.tsx`), 'utf8')).not.toContain('animate-[');
    }
  });
});

// The glide belongs to the answer rows only. All set, the circle emblem and moment, the progress bar and the
// Modal keep their own motion. (This replaced a "no uncommitted diff against HEAD" check, which failed on any
// unrelated edit and could never fail once committed.)
describe('first run glide: surfaces that must not take it', () => {
  const GLIDE = /fr-glide|--fr-i\b|--fr-rise|ease-glide|dur-glide|FirstRunRows/;

  it('NEGATIVE: AllSetStep, CircleEmblem, FlowProgress, FirstRunCircleMoment and Modal.tsx use none of the glide motion', () => {
    const files = ['AllSetStep', 'CircleEmblem', 'FlowProgress', 'FirstRunCircleMoment'].map((f) => join(dir, `${f}.tsx`));
    files.push(join(ROOT, 'components', 'ui', 'Modal.tsx'));
    for (const f of files) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(GLIDE);
    }
  });

  it('NEGATIVE: no other source file applies the glide utility, only FirstRunRows', () => {
    const users = (readdirSync(ROOT, { recursive: true }) as string[])
      .map((f) => f.replace(/\\/g, '/'))
      .filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__') && !/\.test\.tsx?$/.test(f))
      .filter((f) => readFileSync(join(ROOT, f), 'utf8').includes('animate-fr-glide-rise'));
    expect(users).toEqual(['components/circles/firstRun/FirstRunRows.tsx']);
  });
});
