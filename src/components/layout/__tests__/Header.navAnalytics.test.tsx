import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@/i18n';
import { Header } from '@/components/layout/Header';
import { useCircles } from '@/hooks/useCircles';
import { Analytics } from '@/lib/analytics';

vi.mock('@/components/layout/NotificationBell', () => ({ NotificationBell: () => null }));
vi.mock('@/hooks/useCircles', () => ({ useCircles: vi.fn() }));
const mockUseCircles = vi.mocked(useCircles);

const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i + 1}`, name: `Circle ${i + 1}`, recipient_name: 'R' }));

function renderHeader(n: number, path = '/circles/c1/meds') {
  mockUseCircles.mockReturnValue({ data: mk(n), isLoading: false, isError: false, refetch: vi.fn() } as never);
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/circles/:circleId/:section" element={<Header />} />
        <Route path="*" element={<p>elsewhere</p>} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.spyOn(Analytics, 'backToCirclesTapped').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('back_to_circles_tapped (the circle switcher: "All circles")', () => {
  it('POSITIVE: choosing All circles fires once with the main destination and the circle-count bucket', async () => {
    renderHeader(2, '/circles/c1/meds');
    await userEvent.click(screen.getByRole('button', { name: /Switch circle/ }));
    expect(Analytics.backToCirclesTapped).not.toHaveBeenCalled(); // opening the menu is not leaving
    await userEvent.click(screen.getByRole('menuitem', { name: 'All circles' }));
    expect(Analytics.backToCirclesTapped).toHaveBeenCalledTimes(1);
    expect(Analytics.backToCirclesTapped).toHaveBeenCalledWith({ fromLevelTab: 'care', circleCount: 2 });
  });

  it('NEGATIVE: nothing fires on mount, and switching to ANOTHER circle is not "back to circles"', async () => {
    renderHeader(3, '/circles/c1/emergency');
    expect(Analytics.backToCirclesTapped).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: /Switch circle/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Circle 2' }));
    expect(Analytics.backToCirclesTapped).not.toHaveBeenCalled();
  });
});
