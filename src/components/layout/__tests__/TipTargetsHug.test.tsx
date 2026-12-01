import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@/i18n';

vi.mock('@/api/inbox', () => ({ getInbox: vi.fn(), getInboxUnread: vi.fn(), markInboxRead: vi.fn() }));
vi.mock('@/hooks/useCircles', () => ({ useCircles: vi.fn() }));

import { getInboxUnread } from '@/api/inbox';
import { useCircles } from '@/hooks/useCircles';
import { CareTabs } from '@/components/layout/CareTabs';
import { NotificationBell } from '@/components/layout/NotificationBell';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { useAuthStore } from '@/store/authStore';
import { findTipTarget, measureElement } from '@/tips/targets';

// Tip highlights hug the visible control (owner rule, 1.4.4): care_tabs and care_scope are the bordered
// track itself, inbox_bell is the bell link that holds its count badge.

const BOX = (x: number, y: number, width: number, height: number) =>
  ({ x, y, width, height, top: y, left: x, right: x + width, bottom: y + height, toJSON: () => ({}) }) as DOMRect;

/** The tablist (and the bell link) get the real control box; any other element reports a wider/taller one. */
function layout(own: (el: HTMLElement) => DOMRect | null): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return own(this) ?? BOX(0, 0, 390, 120);
  });
}

afterEach(() => vi.restoreAllMocks());

describe('care_tabs / care_scope', () => {
  it('POSITIVE: care_tabs is the visible tab strip (the tablist), measured box = its box, at phone width', () => {
    render(
      <MemoryRouter initialEntries={['/circles/c1/calendar']}>
        <Routes>
          <Route path="/circles/:circleId/*" element={<CareTabs />} />
        </Routes>
      </MemoryRouter>
    );
    layout((el) => (el.getAttribute('role') === 'tablist' ? BOX(20, 8, 350, 40) : null));
    const strip = screen.getByRole('tablist');
    expect(findTipTarget('care_tabs')).toBe(strip);
    expect(measureElement(findTipTarget('care_tabs'))).toEqual({ x: 20, y: 8, width: 350, height: 40 });
  });

  it('NEGATIVE: care_tabs is not the padded wrapper around the strip', () => {
    render(
      <MemoryRouter initialEntries={['/circles/c1/calendar']}>
        <Routes>
          <Route path="/circles/:circleId/*" element={<CareTabs />} />
        </Routes>
      </MemoryRouter>
    );
    layout((el) => (el.getAttribute('role') === 'tablist' ? BOX(20, 8, 350, 40) : null));
    const strip = screen.getByRole('tablist');
    expect(findTipTarget('care_tabs')).not.toBe(strip.parentElement);
    expect(findTipTarget('care_tabs')!.parentElement!.parentElement!.hasAttribute('data-tip-target')).toBe(false);
    expect(document.querySelectorAll('[data-tip-target="care_tabs"]')).toHaveLength(1);
  });

  it('POSITIVE + NEGATIVE: care_scope is the scope control track, not the wrapper that adds bottom padding', () => {
    render(
      <div data-testid="calendar-mode-wrap" className="max-w-sm pb-2">
        <SegmentedControl tip="care_scope" label="Mode" value="schedule" onChange={() => {}} options={[{ value: 'schedule', label: 'Schedule' }, { value: 'shifts', label: 'Shifts' }]} />
      </div>
    );
    layout((el) => (el.getAttribute('role') === 'tablist' ? BOX(20, 8, 320, 40) : null));
    const track = screen.getByRole('tablist');
    expect(findTipTarget('care_scope')).toBe(track);
    expect(findTipTarget('care_scope')).not.toBe(screen.getByTestId('calendar-mode-wrap'));
    expect(measureElement(findTipTarget('care_scope'))).toEqual({ x: 20, y: 8, width: 320, height: 40 });
  });
});

describe('inbox_bell', () => {
  it('POSITIVE: with a count badge the target is the bell link and the badge lies inside its box (bell + badge, nothing wider)', async () => {
    useAuthStore.setState({ isAuthenticated: true });
    vi.mocked(getInboxUnread).mockResolvedValue({ unread_count: 120, by_circle: null });
    vi.mocked(useCircles).mockReturnValue({ data: undefined } as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/x']}>
          <Routes>
            <Route path="/x" element={<div data-testid="header-row"><NotificationBell /></div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const badge = await screen.findByTestId('notification-bell-count');
    await waitFor(() => expect(badge).toHaveTextContent('99+'));
    const link = screen.getByTestId('notification-bell');
    layout((el) =>
      el === link ? BOX(300, 10, 44, 44) : el === badge ? BOX(314, 10, 30, 20) : null
    );
    const target = findTipTarget('inbox_bell')!;
    expect(target).toBe(link);
    expect(target).not.toBe(screen.getByTestId('header-row'));
    const t = measureElement(target)!;
    const b = measureElement(badge)!;
    expect(t).toEqual({ x: 300, y: 10, width: 44, height: 44 });
    expect(b.x).toBeGreaterThanOrEqual(t.x);
    expect(b.x + b.width).toBeLessThanOrEqual(t.x + t.width);
    expect(b.y).toBeGreaterThanOrEqual(t.y);
    expect(target.contains(badge)).toBe(true);
    expect(document.querySelectorAll('[data-tip-target="inbox_bell"]')).toHaveLength(1);
  });
});
