import { render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@/i18n';
import { Analytics } from '@/lib/analytics';
import { clearFirstRun, setFirstRunDraft } from '@/lib/firstRunDraft';
import { resetFirstRunFunnelForTests } from '@/lib/firstRunFunnel';
import { SignupConsentBoxes } from '@/components/auth/SignupConsentBoxes';
import { CircleEmblem } from '../CircleEmblem';
import { FlowProgress, WEB_FIRST_RUN_STEPS } from '../FlowProgress';
import { FirstRunRows } from '../FirstRunRows';
import { FirstRunItemStep } from '../FirstRunItemStep';

// 1.4.6 mock parity (coordinator review of the side-by-sides, 12-05): tiles, plain emblem, full bar on the account
// page, moss legal links, a visible 1px card line. jsdom has no layout, so these pin the classes and the DOM;
// the Playwright LAYOUT test checks the real geometry.

const withQuery = (ui: ReactElement): ReactElement => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>
);

beforeEach(() => {
  clearFirstRun();
  sessionStorage.clear();
  resetFirstRunFunnelForTests();
  vi.spyOn(Analytics, 'firstRunStepViewed').mockImplementation(() => {});
  vi.spyOn(Analytics, 'firstRunStepCompleted').mockImplementation(() => {});
});

describe('medication "When?" and "What time?" are two-column tiles (mock 04)', () => {
  beforeEach(() => setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false }));

  it('POSITIVE: the repeat choices sit in a two-column grid as tiles, not pills', () => {
    render(withQuery(<FirstRunItemStep need="medication" recipientName="Rosa" isSelfCare={false} onDone={vi.fn()} />));
    const grid = screen.getByTestId('fr-repeat-tiles');
    expect(grid.className).toMatch(/\bgrid\b/);
    expect(grid.className).toMatch(/\bgrid-cols-2\b/);
    // Every day, Every week, When needed, then the Custom… tile (a toggle, mobile parity).
    const radios = within(grid).getAllByRole('radio');
    expect(radios).toHaveLength(3);
    const custom = within(grid).getByTestId('fr-repeat-custom');
    for (const r of [...radios, custom]) expect(r.className).not.toMatch(/rounded-full|rounded-pill/);
  });

  it('POSITIVE: the time row becomes a two-column grid at the 16px radius; NEGATIVE: no pill radius', () => {
    render(withQuery(<FirstRunItemStep need="medication" recipientName="Rosa" isSelfCare={false} onDone={vi.fn()} />));
    const page = screen.getByTestId('first-run-item');
    expect(page.className).toContain('[&_[data-testid=time-chip-row]]:grid-cols-2');
    expect(page.className).toContain('[&_.rounded-2xl]:rounded-lg!');
    const checks = within(screen.getByTestId('time-chip-row')).getAllByRole('checkbox');
    expect(checks.length).toBeGreaterThanOrEqual(4);
    for (const c of checks) expect(c.className).not.toMatch(/rounded-full|rounded-pill/);
  });
});

describe('medication Custom… (mobile parity: five)', () => {
  beforeEach(() => setFirstRunDraft({ recipientName: 'Rosa', isSelfCare: false }));

  it('POSITIVE: Custom… opens Once, Every other day, Some days, Monthly, Yearly; NEGATIVE: closed, none are offered', async () => {
    const user = (await import('@testing-library/user-event')).default.setup();
    render(withQuery(<FirstRunItemStep need="medication" recipientName="Rosa" isSelfCare={false} onDone={vi.fn()} />));
    expect(screen.queryByTestId('fr-repeat-custom-panel')).not.toBeInTheDocument();
    const custom = screen.getByTestId('fr-repeat-custom');
    expect(custom).toHaveAttribute('aria-expanded', 'false');
    await user.click(custom);
    const panel = screen.getByTestId('fr-repeat-custom-panel');
    expect(within(panel).getAllByRole('radio').map((r) => r.textContent)).toEqual([
      'Once',
      'Every other day',
      'Some days',
      'Monthly',
      'Yearly',
    ]);
    // Once has no "Repeats until"; a repeating rule keeps it.
    await user.click(within(panel).getByRole('radio', { name: 'Once' }));
    expect(screen.queryByTestId('fr-item-repeats-until')).not.toBeInTheDocument();
    await user.click(within(panel).getByRole('radio', { name: 'Monthly' }));
    expect(screen.getByTestId('fr-item-repeats-until')).toBeInTheDocument();
    expect(custom).toHaveAttribute('aria-expanded', 'true');
  });
});

describe('account page emblem and progress (mock 05)', () => {
  it('POSITIVE: seat={false} draws the plain emblem; NEGATIVE: the default keeps the seat for the other callers', () => {
    const { container, rerender } = render(<CircleEmblem initial="R" state="ready" size={96} seat={false} />);
    expect(container.querySelector('[data-testid="circle-emblem-seat"]')).toBeNull();
    rerender(<CircleEmblem initial="R" state="ready" size={96} />);
    expect(container.querySelector('[data-testid="circle-emblem-seat"]')).not.toBeNull();
  });

  it('POSITIVE: the account step is a full bar; NEGATIVE: the item page is not full (6 of 7)', () => {
    const { rerender } = render(<FlowProgress current={WEB_FIRST_RUN_STEPS} />);
    expect(screen.getByTestId('first-run-progress')).toHaveAttribute('data-percent', '100');
    expect(WEB_FIRST_RUN_STEPS).toBe(7);
    rerender(<FlowProgress current={6} />);
    expect(screen.getByTestId('first-run-progress')).toHaveAttribute('data-percent', '86');
  });
});

describe('legal links and answer cards', () => {
  it('POSITIVE: Terms and Privacy links are moss (one accent); NEGATIVE: never terracotta; the box stays', () => {
    render(
      <SignupConsentBoxes
        termsAccepted={false}
        onTermsChange={() => {}}
        europe={false}
        healthAccepted={false}
        onHealthChange={() => {}}
      />
    );
    const links = screen.getAllByRole('link');
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const a of links) {
      expect(a.className).toMatch(/\btext-moss\b/);
      expect(a.className).not.toMatch(/terracotta/);
    }
    expect(screen.getByRole('checkbox')).not.toBeChecked();
  });

  it('POSITIVE: answer cards use the mock 1px line token (line); NEGATIVE: not the fainter line-2', () => {
    render(<FirstRunRows labelledBy="x" onPick={() => {}} options={[{ id: 'a', label: 'A parent', testId: 'fr-a' } as never]} />);
    const row = screen.getByText('A parent').closest('[data-row-shape="card"]')!;
    expect(row.className).toMatch(/\bborder-line\b/);
    expect(row.className).not.toMatch(/\bborder-line-2\b/);
  });
});
