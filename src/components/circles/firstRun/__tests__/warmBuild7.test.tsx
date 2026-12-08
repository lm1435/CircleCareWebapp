import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import '@/i18n';
import i18n from '@/i18n';
import { Analytics } from '@/lib/analytics';
import { clearFirstRun, setFirstRunDraft } from '@/lib/firstRunDraft';
import { FirstRunItemStep } from '../FirstRunItemStep';
import { FirstRunNameStep } from '../FirstRunNameStep';
import { WARM_HERO_FOCUS, WARM_HERO_IMAGES, warmFocusFor } from '../warm';
import { WarmBackground } from '../WarmArea';

// Build 7 (owner 2026-12-07): deep moss buttons on the photo, a see-through Reminders row, and placeholders.

const CSS = readFileSync(join(process.cwd(), 'src/styles/globals.css'), 'utf8');
const block = (selector: string): string => {
  const at = CSS.indexOf(selector);
  expect(at, selector).toBeGreaterThan(-1);
  return CSS.slice(at, CSS.indexOf('}', at));
};
const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const lum = (rgb: number[]) => {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : Math.pow((v / 255 + 0.055) / 1.055, 2.4)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const wrap = (ui: ReactElement) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>{ui}</MemoryRouter>
  </QueryClientProvider>
);

beforeEach(async () => {
  clearFirstRun();
  sessionStorage.clear();
  await i18n.changeLanguage('en');
  vi.spyOn(Analytics, 'firstRunStepViewed').mockImplementation(() => {});
  setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
});

describe('warm pages: the filled button (globals.css)', () => {
  const rule = () => block(".cc-warm .bg-primary-fill,\n.cc-welcome .bg-primary-fill {");

  it('POSITIVE: the LIGHT theme moss with white text, at least 4.5:1, in every theme', () => {
    const light = CSS.match(/--color-primary-fill: (#[0-9a-f]{6});/)![1];
    expect(rule()).toContain(`--color-primary-fill: ${light};`);
    expect(rule()).toContain('--color-on-primary: #ffffff;');
    expect((lum(hex('#ffffff')) + 0.05) / (lum(hex(light)) + 0.05)).toBeGreaterThanOrEqual(4.5);
  });

  it('POSITIVE: disabled is dimmed white on see-through moss, not half opacity', () => {
    const off = block(".cc-warm .bg-primary-fill:is(:disabled, [aria-disabled='true']) {");
    expect(off).toContain('opacity: 1;');
    expect(off).toContain('color: rgba(255, 255, 255, 0.78);');
  });

  it('NEGATIVE: no warm rule leaves a dark label on a sage button, and the app themes are untouched', () => {
    const welcome = CSS.slice(CSS.indexOf('/* The welcome page below the desktop split'));
    expect(welcome).not.toContain('--color-on-primary: #14130f');
    // The dark theme's own button keeps its sage and dark label on working screens.
    expect(CSS).toMatch(/--color-primary-fill: #8a9e78;[\s\S]{0,200}--color-on-primary: #14130f;/);
  });

  it('POSITIVE: the Reminders row is see-through on warm pages only', () => {
    expect(block('.cc-warm [data-reminders-row] {')).toContain('background-color: var(--color-cream);');
    expect(CSS).not.toMatch(/^\[data-reminders-row\]/m);
  });
});

describe('first-run placeholders', () => {
  it.each([
    ['medication', 'e.g., Metformin'],
    ['appointment', 'e.g., Dentist'],
    ['task', 'e.g., Refill pills'],
  ] as const)('POSITIVE: the first %s title has an example', (need, example) => {
    render(wrap(<FirstRunItemStep need={need} recipientName="Rosa" isSelfCare={false} onDone={() => {}} />));
    expect(screen.getByPlaceholderText(example)).toHaveAttribute('id', 'fr-item-title');
  });

  it('NEGATIVE: only the medication box shows a label; the others are named for screen readers only', () => {
    const { unmount } = render(wrap(<FirstRunItemStep need="appointment" recipientName="Rosa" isSelfCare={false} onDone={() => {}} />));
    expect(screen.getByText('Title')).toHaveClass('sr-only');
    expect(screen.getByLabelText('Title')).toHaveAttribute('id', 'fr-item-title');
    unmount();
    render(wrap(<FirstRunItemStep need="medication" recipientName="Rosa" isSelfCare={false} onDone={() => {}} />));
    expect(screen.getByText('Medication name')).not.toHaveClass('sr-only');
  });

  it.each(['parent', 'partner', 'child', 'someone'] as const)('POSITIVE (%s): the name box says "First name"', (relationship) => {
    render(wrap(<FirstRunNameStep relationship={relationship} onDone={() => {}} />));
    expect(screen.getByPlaceholderText('First name')).toBeInTheDocument();
    // NEGATIVE: never the question's words again.
    expect(screen.queryByPlaceholderText(/their first name/i)).toBeNull();
  });
});

describe('warm photos keep the faces', () => {
  it('POSITIVE: the photo on the page is anchored at its own head height', () => {
    const { container } = render(<WarmBackground />);
    const img = container.querySelector('img')!;
    expect(img.style.objectPosition).toBe(warmFocusFor(img.getAttribute('src')!));
  });

  it('NEGATIVE: no photo is centred or lower (that cut the heads off in a wide window)', () => {
    expect(WARM_HERO_FOCUS).toHaveLength(WARM_HERO_IMAGES.length);
    for (const focus of WARM_HERO_FOCUS) expect(Number(focus.match(/(\d+)%$/)![1])).toBeLessThan(50);
  });
});
