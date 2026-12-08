import { act, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '@/i18n';
import i18n from '@/i18n';
import { Analytics } from '@/lib/analytics';
import { clearFirstRun, peekFirstRunDraft, setFirstRunDraft, setFirstRunItem } from '@/lib/firstRunDraft';
import { resetFirstRunFunnelForTests } from '@/lib/firstRunFunnel';
import { DEFAULT_REMINDERS } from '@/lib/firstRunItem';
import { AuthShell } from '@/components/auth/AuthShell';
import { FirstRunItemStep } from '../FirstRunItemStep';
import { FirstRunWhoStep } from '../FirstRunWhoStep';
import { WarmArea } from '../WarmArea';
import { Toggle } from '@/components/ui';
import WelcomePage from '@/pages/WelcomePage';
import { currentWarmPhoto, pickWarmPhoto, resetWarmPhotoForTests, WARM_HERO_IMAGES } from '../warm';

// Build 5: the warm photo look, the one supporting line, and a first appointment whose time has passed.

const withQuery = (ui: ReactElement): ReactElement => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>{ui}</MemoryRouter>
  </QueryClientProvider>
);

const CSS = readFileSync(join(process.cwd(), 'src/styles/globals.css'), 'utf8');

let drafted: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  clearFirstRun();
  sessionStorage.clear();
  resetFirstRunFunnelForTests();
  resetWarmPhotoForTests();
  vi.spyOn(Analytics, 'firstRunStepViewed').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunStepCompleted').mockImplementation(() => {});
  drafted = vi.spyOn(Analytics, 'firstRunItemDrafted').mockImplementation(() => {});
  drafted.mockClear();
  setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('warm photo look', () => {
  it('POSITIVE: one photo is picked and every later page shows the same one', () => {
    const index = pickWarmPhoto();
    expect(currentWarmPhoto()).toBe(WARM_HERO_IMAGES[index]);
    const { unmount } = render(<WarmArea>a</WarmArea>);
    const first = screen.getByTestId('warm-background').querySelector('img')!.getAttribute('src');
    unmount();
    render(<WarmArea>b</WarmArea>);
    const bg = screen.getByTestId('warm-background');
    expect(bg.querySelector('img')!.getAttribute('src')).toBe(first);
    expect(bg).toHaveAttribute('aria-hidden', 'true');
    expect(bg.querySelector('img')).toHaveAttribute('alt', '');
  });

  it('NEGATIVE: switched off (and AuthShell without `warm`, as Sign in is) there is no photo and no warm class', () => {
    const { container } = render(<WarmArea on={false}>x</WarmArea>);
    expect(screen.queryByTestId('warm-background')).not.toBeInTheDocument();
    expect(container.querySelector('.cc-warm')).toBeNull();
    const shell = render(withQuery(<AuthShell>form</AuthShell>));
    expect(shell.container.querySelector('.cc-warm')).toBeNull();
    expect(screen.queryByTestId('warm-background')).not.toBeInTheDocument();
  });

  it('POSITIVE: Reduce Transparency drops the photo, Reduce Motion drops the fade, a selected choice has a check', () => {
    expect(CSS).toMatch(/prefers-reduced-transparency: reduce[\s\S]*\.cc-warm-bg img,[\s\S]*display: none/);
    expect(CSS).toMatch(/prefers-reduced-motion: reduce[\s\S]*\.cc-warm-fade[\s\S]*animation: none/);
    expect(CSS).toMatch(/\.cc-warm button\[role='radio'\]\[aria-checked='true'\]::after/);
  });

  it('NEGATIVE: every colour rule of the warm look is scoped to .cc-warm / .cc-welcome', () => {
    const warm = CSS.slice(CSS.indexOf('.cc-warm {'));
    const selectors = warm
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .match(/^[ \t]*[^\s@}][^{};]*(?=\{)/gm)!;
    for (const s of selectors) expect(s.trim()).toMatch(/^\.cc-(warm|welcome)/);
    expect(selectors.length).toBeGreaterThan(10);
  });
});

/** WCAG contrast of two opaque colours. */
const ratio = (a: number[], b: number[]): number => {
  const lum = ([r, g, bl]: number[]) => {
    const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(bl);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('the Reminders switch on a warm page', () => {
  const rule = (selector: string): string => {
    const at = CSS.indexOf(`\n${selector} {`);
    expect(at).toBeGreaterThan(-1);
    return /background-color: ([^;]+);/.exec(CSS.slice(at))![1];
  };

  it('POSITIVE: a solid white knob, at least 3:1 on both tracks', () => {
    expect(rule('.cc-warm [data-switch-knob]')).toBe('#ffffff');
    expect(rule('.cc-warm [data-switch-track].bg-selected-fill')).toBe('#84986f');
    expect(ratio([255, 255, 255], [0x84, 0x98, 0x6f])).toBeGreaterThanOrEqual(3);
    // The off track is white at 40% over the warm card colour.
    expect(rule('.cc-warm [data-switch-track].bg-line-strong')).toBe('rgba(255, 255, 255, 0.4)');
    expect(ratio([255, 255, 255], [0x4a, 0x3e, 0x34].map((v) => 255 * 0.4 + v * 0.6))).toBeGreaterThanOrEqual(3);
    render(<Toggle label="Reminders" checked onChange={() => {}} />);
    const sw = screen.getByRole('switch');
    expect(sw.querySelector('[data-switch-track] [data-switch-knob]')).not.toBeNull();
  });

  it('NEGATIVE: no switch rule applies outside .cc-warm, so switches elsewhere keep the cream knob', () => {
    const rules = CSS.match(/^[^\n{}]*\[data-switch-[a-z]+\][^{]*\{/gm)!;
    expect(rules).toHaveLength(3);
    for (const r of rules) expect(r.startsWith('.cc-warm ')).toBe(true);
    render(<Toggle label="Reminders" checked onChange={() => {}} />);
    expect(screen.getByRole('switch').querySelector('[data-switch-knob]')!.className).toContain('bg-cream');
  });
});

describe('the welcome page', () => {
  const page = () => render(withQuery(<WelcomePage />));

  it('POSITIVE: Reduce Transparency hides the photo behind the words and paints them solid', () => {
    expect(CSS).toMatch(
      /prefers-reduced-transparency: reduce\) and \(max-width: 1279\.98px\) \{\s*\.cc-welcome-photo \{\s*display: none;\s*\}\s*\.cc-welcome-page,\s*\.cc-welcome-page \.cc-welcome \{\s*background: #24170e;/,
    );
    page();
    expect(screen.getByTestId('welcome-page')).toHaveClass('cc-welcome-page');
    expect(screen.getByTestId('welcome-hero-photo')).toHaveClass('cc-welcome-photo');
  });

  it('NEGATIVE: the line under the headline is not dimmed white', () => {
    const { container } = page();
    expect(container.querySelector('h1 + *')!.className).toContain('text-on-photo!');
    expect(container.innerHTML).not.toContain('text-on-photo/90');
  });
});

describe('typing pages blur the photo', () => {
  const field = (ui: ReactElement): Element | null => render(withQuery(ui)).container.querySelector('[data-field-shell]');

  it('POSITIVE: the rule blurs any warm page with a text box, and the item page has one', () => {
    expect(CSS).toMatch(/\.cc-warm:has\(\[data-field-shell\]\) \.cc-warm-bg img \{\s*filter: blur/);
    expect(field(<FirstRunItemStep need="appointment" recipientName="Rosa" isSelfCare={false} onDone={vi.fn()} />)).not.toBeNull();
  });

  it('NEGATIVE: the Who page has no box, so its photo stays sharp', () => {
    expect(field(<FirstRunWhoStep onDone={vi.fn()} />)).toBeNull();
  });
});

describe('one supporting line under the title', () => {
  it('POSITIVE: the Who page has it, in the serif heading block', () => {
    render(withQuery(<FirstRunWhoStep onDone={vi.fn()} />));
    expect(screen.getByTestId('first-run-subtitle')).toHaveTextContent('No right answer, just yours.');
    expect(screen.getByRole('heading', { level: 1 }).className).toContain('cc-warm-title');
  });

  it('NEGATIVE: every language has its own line (never the key, never the English one in Spanish)', async () => {
    for (const lang of ['es', 'fr', 'de', 'it', 'pt']) {
      for (const step of ['who', 'name', 'need', 'ownName', 'item']) {
        const text = i18n.getFixedT(lang, 'circles')(`firstRun.v146.sub.${step}`);
        expect(text).not.toContain('firstRun.');
        expect(text).not.toBe(i18n.getFixedT('en', 'circles')(`firstRun.v146.sub.${step}`));
      }
    }
  });
});

describe('a first appointment whose time has passed today', () => {
  const TODAY = '2026-12-07';
  const seed = (type: 'appointment' | 'task', time: string, date = TODAY): void => {
    setFirstRunItem({ type, title: 'Dentist', date, times: [time], reminders: DEFAULT_REMINDERS });
  };
  const show = (need: 'appointment' | 'task') =>
    render(withQuery(<FirstRunItemStep need={need} recipientName="Rosa" isSelfCare={false} onDone={vi.fn()} />));
  const at = (h: number, m = 0): void => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 7, h, m));
  };
  const note = () => screen.getByTestId('fr-item-time-passed');

  it('POSITIVE: it says so, the day shows tomorrow, and tomorrow is what is saved and counted', () => {
    at(14);
    seed('appointment', '09:00');
    show('appointment');
    expect(note().textContent).toMatch(/9:00.*tomorrow/i);
    expect(note()).toHaveAttribute('role', 'status');
    fireEvent.click(screen.getByTestId('fr-item-add'));
    expect(peekFirstRunDraft()?.item?.date).toBe('2026-12-08');
    expect(drafted).toHaveBeenCalledWith(expect.objectContaining({ movedToTomorrow: true }));
  });

  it('NEGATIVE: a time still ahead stays today with no line', () => {
    at(8);
    seed('appointment', '09:00');
    show('appointment');
    expect(note().textContent).toBe('');
    fireEvent.click(screen.getByTestId('fr-item-add'));
    expect(peekFirstRunDraft()?.item?.date).toBe(TODAY);
    expect(drafted).toHaveBeenCalledWith(expect.objectContaining({ movedToTomorrow: false }));
  });

  it('NEGATIVE: a later day is never moved, and a task is never moved', () => {
    at(14);
    seed('appointment', '09:00', '2026-12-10');
    const first = show('appointment');
    expect(note().textContent).toBe('');
    fireEvent.click(screen.getByTestId('fr-item-add'));
    expect(peekFirstRunDraft()?.item?.date).toBe('2026-12-10');
    first.unmount();
    seed('task', '09:00');
    show('task');
    expect(screen.queryByTestId('fr-item-time-passed')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('fr-item-add'));
    expect(peekFirstRunDraft()?.item?.date).toBe(TODAY);
  });

  it('NEGATIVE: the day is never moved unannounced: if the time passes before Add, the page redraws first', () => {
    at(8, 59);
    seed('appointment', '09:00');
    show('appointment');
    act(() => {
      vi.setSystemTime(new Date(2026, 11, 7, 9, 1));
    });
    fireEvent.click(screen.getByTestId('fr-item-add'));
    expect(drafted).not.toHaveBeenCalled();
    expect(note().textContent).toMatch(/tomorrow/i);
    act(() => {
      vi.setSystemTime(new Date(2026, 11, 7, 9, 2));
    });
    fireEvent.click(screen.getByTestId('fr-item-add'));
    expect(peekFirstRunDraft()?.item?.date).toBe('2026-12-08');
  });
});
